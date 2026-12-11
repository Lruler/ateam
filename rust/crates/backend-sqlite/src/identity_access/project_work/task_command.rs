use std::{collections::HashMap, sync::LazyLock};

use regex::Regex;
use silverhand_backend_core::{
    conversation_messaging::messaging::task::{TaskStatus, TaskTitle},
    foundation::{identity::WorkspaceId, name_canonicalization::fold_name_key},
    identity_access::project_work::{ProjectTaskEvent, ProjectTaskEventKind as Kind},
};
use sqlx::SqliteConnection;

use crate::conversation_messaging::messaging::authorities::encode_name_segment;

use super::turn::Candidate;

pub(super) enum TaskCommand {
    Create {
        target: String,
        title: String,
    },
    Claim {
        selector: Selector,
        workspace: Workspace,
    },
    Status {
        selector: Selector,
        workspace: Workspace,
        status: TaskStatus,
    },
}

pub(super) enum Selector {
    Number(i64),
    Id(String),
}

pub(super) enum Workspace {
    Current,
    Id(String),
    Name(String),
}

static WORD: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"[\p{L}\p{N}\p{M}_./:#@%+=-]+|'[^'\r\n\x00]+'|"[^"\\$`\r\n\x00]+""#)
        .expect("literal task command word")
});
static HEREDOC: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^<<[ \t]*([A-Za-z_][A-Za-z_0-9]*|'[A-Za-z_][A-Za-z_0-9]*')$").unwrap()
});

/// Recognize only a plain CLI invocation. Its successfully persisted mutation
/// supplies the evidence; a command string is never executed or shown.
pub(super) fn parse(command: &str) -> Option<TaskCommand> {
    let (head, body) = command
        .split_once('\n')
        .map_or((command, None), |(head, body)| {
            (head, Some(body.trim_end()))
        });
    let mut head = head.trim();
    if let Some(body) = body.filter(|body| !body.is_empty()) {
        let (before, delimiter) = head.rsplit_once(" <<")?;
        let delimiter = format!("<<{delimiter}");
        let marker = HEREDOC
            .captures(&delimiter)?
            .get(1)?
            .as_str()
            .trim_matches('\'');
        if body.lines().any(|line| line == marker) {
            if body.lines().last() != Some(marker) {
                return None;
            }
        } else if !body.rsplit_once("...<truncated ").is_some_and(|(_, tail)| {
            tail.strip_suffix(" chars>")
                .is_some_and(|count| count.parse::<usize>().is_ok())
        }) {
            return None;
        }
        head = before.trim_end();
    }
    let head = head.strip_suffix(" 2>&1").unwrap_or(head).trim_end();
    let mut rest = head
        .strip_prefix("maestro ")
        .or_else(|| head.strip_prefix("silverhand "))?;
    rest = rest.trim_start().strip_prefix("task ")?;
    let (verb, mut rest) = rest.trim_start().split_once(char::is_whitespace)?;
    let mut words = Vec::new();
    while !rest.trim_start().is_empty() {
        rest = rest.trim_start();
        let word = WORD.find(rest).filter(|word| word.start() == 0)?;
        let raw = word.as_str();
        words.push(
            raw.strip_prefix(['\'', '"'])
                .and_then(|s| s.strip_suffix(['\'', '"']))
                .unwrap_or(raw),
        );
        rest = &rest[word.end()..];
        if !rest.is_empty() && !rest.starts_with(char::is_whitespace) {
            return None;
        }
    }
    let mut words = words.into_iter();
    let mut selector = None;
    let mut workspace = None;
    let mut target = None;
    let mut title = None;
    let mut status = None;
    while let Some(word) = words.next() {
        match word {
            "--id" if selector.is_none() => selector = Some(Selector::Id(words.next()?.to_owned())),
            "--workspace-id" if workspace.is_none() => {
                workspace = Some(Workspace::Id(words.next()?.to_owned()))
            }
            "--workspace" if workspace.is_none() => {
                workspace = Some(Workspace::Name(words.next()?.to_owned()))
            }
            "--target" if target.is_none() && verb == "create" => {
                target = Some(words.next()?.to_owned())
            }
            "--title" if title.is_none() && verb == "create" => {
                title = Some(TaskTitle::parse(words.next()?).ok()?.into_inner())
            }
            "--body" | "--claim" if verb == "create" => {}
            "--source-message-id" if verb == "create" => {
                words.next()?;
            }
            "--status" if status.is_none() && verb == "status" => {
                status = Some(TaskStatus::parse(words.next()?).ok()?)
            }
            raw if selector.is_none() && matches!(verb, "claim" | "status") => {
                selector = Some(Selector::Number(
                    raw.parse::<i64>().ok().filter(|number| *number > 0)?,
                ))
            }
            _ => return None,
        }
    }
    let workspace = workspace.unwrap_or(Workspace::Current);
    match verb {
        "create" if selector.is_none() && matches!(workspace, Workspace::Current) => {
            Some(TaskCommand::Create {
                target: target?,
                title: title?,
            })
        }
        "claim" => Some(TaskCommand::Claim {
            selector: selector?,
            workspace,
        }),
        "status" => Some(TaskCommand::Status {
            selector: selector?,
            workspace,
            status: status?,
        }),
        _ => None,
    }
}

impl TaskCommand {
    fn matches(&self, task: &ProjectTaskEvent, project: &str, workspace_name: &str) -> bool {
        match self {
            Self::Create { target, title } => {
                if task.kind != Kind::TaskCreated || task.title != *title {
                    return false;
                }
                let suffix = task
                    .thread_root_id
                    .as_ref()
                    .map_or_else(String::new, |root| format!("/thread:{root}"));
                *target == format!("#conv:{}{suffix}", task.channel_id)
                    || encode_name_segment(workspace_name, 64)
                        .zip(encode_name_segment(&task.channel_title, 128))
                        .is_some_and(|(workspace, channel)| {
                            *target == format!("#{workspace}/{channel}{suffix}")
                        })
            }
            Self::Claim {
                selector,
                workspace,
            } => {
                task.kind == Kind::TaskClaimed
                    && selector.matches(task)
                    && workspace.matches(project, workspace_name)
            }
            Self::Status {
                selector,
                workspace,
                status,
            } => {
                let expected = match task.kind {
                    Kind::TaskStarted => Some(TaskStatus::InProgress),
                    Kind::TaskInReview => Some(TaskStatus::InReview),
                    Kind::TaskCompleted => Some(TaskStatus::Done),
                    Kind::TaskClosed => Some(TaskStatus::Closed),
                    Kind::TaskReopened
                        if matches!(status, TaskStatus::Todo | TaskStatus::InProgress) =>
                    {
                        Some(*status)
                    }
                    _ => None,
                };
                expected == Some(*status)
                    && selector.matches(task)
                    && workspace.matches(project, workspace_name)
            }
        }
    }
}

impl Selector {
    fn matches(&self, task: &ProjectTaskEvent) -> bool {
        match self {
            Self::Number(number) => task.number == *number,
            Self::Id(id) => task.task_id == *id,
        }
    }
}

impl Workspace {
    fn matches(&self, project: &str, workspace_name: &str) -> bool {
        match self {
            Self::Current => true,
            Self::Id(id) => id == project,
            Self::Name(name) => fold_name_key(name) == fold_name_key(workspace_name),
        }
    }
}

pub(super) struct TaskContext<'a> {
    actors: HashMap<(&'a str, &'a str), Vec<(usize, &'a ProjectTaskEvent)>>,
    project: &'a str,
    name: String,
}

impl<'a> TaskContext<'a> {
    pub(super) async fn new(
        conn: &mut SqliteConnection,
        project: &'a WorkspaceId,
        tasks: &'a [ProjectTaskEvent],
    ) -> Result<Self, sqlx::Error> {
        let mut actors: HashMap<_, Vec<_>> = HashMap::new();
        for (index, task) in tasks.iter().enumerate() {
            if task.actor_kind == Some("agent") && task.handoff.is_none() {
                actors
                    .entry((task.channel_id.as_str(), task.agent_id.as_str()))
                    .or_default()
                    .push((index, task));
            }
        }
        let name = if actors.is_empty() {
            String::new()
        } else {
            sqlx::query_scalar("SELECT name FROM workspaces WHERE id=?")
                .bind(project.as_str())
                .fetch_one(conn)
                .await?
        };
        Ok(Self {
            actors,
            project: project.as_str(),
            name,
        })
    }

    pub(super) fn has_actor(&self, channel: &str, agent: &str) -> bool {
        self.actors.contains_key(&(channel, agent))
    }

    pub(super) fn observe(
        &self,
        command: TaskCommand,
        channel: &str,
        agent: &str,
        started: i64,
        finished: i64,
        candidate: Candidate,
        turns: &mut HashMap<usize, Option<Candidate>>,
    ) {
        let Some(tasks) = self.actors.get(&(channel, agent)) else {
            return;
        };
        let mut matching = tasks.iter().filter(|(_, task)| {
            (started..=finished).contains(&task.at)
                && command.matches(task, self.project, &self.name)
        });
        let Some((index, _)) = matching.next() else {
            return;
        };
        if matching.next().is_some() {
            return;
        }
        turns
            .entry(*index)
            .and_modify(|turn| *turn = None)
            .or_insert(Some(candidate));
    }
}
