use regex::Regex;
use std::sync::LazyLock;

pub(super) struct CommitSubject {
    pub title: String,
    pub repository: Option<String>,
}

// A successful shell result proves a commit only for this small subset:
// a literal `git commit -m` at the end of a plain && chain. A pipeline,
// dry run, substitution, truncated invocation or trailing command can
// succeed without creating a commit. Never evaluate recorded commands.
static COMMIT: LazyLock<Regex> = LazyLock::new(|| {
    const WORD: &str = r#"(?:[a-zA-Z0-9_./:@%+=-]+|'[^'\r\n\x00]+'|"[^"\\$`\r\n\x00]+")"#;
    Regex::new(&format!(
        concat!(
            r#"\A[ \t]*(?:cd[ \t]+(?P<dir>{0})[ \t]*&&[ \t]*)?"#,
            r#"(?:git[ \t]+add[ \t]+{0}(?:[ \t]+{0})*[ \t]*&&[ \t]*)?"#,
            r#"git[ \t]+commit[ \t]+-m[ \t]+(?:'(?P<single>[^'\x00]*)'|"(?P<double>[^"\\$`\x00]*)")"#,
            r#"(?:[ \t]+2>&1)?[ \t\r\n]*\z"#,
        ),
        WORD,
    ))
    .expect("literal git commit pattern")
});

pub(super) fn commit_subject(command: &str) -> Option<CommitSubject> {
    let captures = COMMIT.captures(command)?;
    let title = captures
        .name("single")
        .or_else(|| captures.name("double"))?
        .as_str()
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())?
        .chars()
        .take(180)
        .collect();
    let repository = captures.name("dir").and_then(|dir| {
        let path = dir.as_str().trim_matches(['\'', '"']).trim_end_matches('/');
        let name = path
            .rsplit('/')
            .next()
            .filter(|name| !matches!(*name, "" | "." | ".."))?;
        Some(name.chars().take(120).collect())
    });
    Some(CommitSubject { title, repository })
}
