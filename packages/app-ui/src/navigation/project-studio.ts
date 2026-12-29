import { buildTaskOpenUrl, routes, withTaskQuery } from "@/router";

export type StudioAction =
  | "work"
  | "rules"
  | "chat"
  | "tasks"
  | "changes"
  | "projects"
  | "members"
  | "computers"
  | "activity"
  | "settings";

export function scopedStudioUrl(
  action: "work" | "tasks" | "changes" | "rules",
  project: string | null,
) {
  const params = new URLSearchParams();
  if (project !== null || action === "rules") params.set("project", project ?? "");
  if (action === "changes" || action === "rules") params.set("view", action);
  const search = params.toString();
  return (action === "tasks" ? routes.tasks() : routes.work()) + (search ? `?${search}` : "");
}

/** Entering a task from a project lands on that project's board when dismissed. */
export function studioTaskUrl(project: string | null, taskId: string) {
  const params = new URLSearchParams();
  if (project !== null) params.set("project", project);
  return buildTaskOpenUrl(routes.tasks(), params.toString(), taskId);
}

export const taskStages = ["all", "in_review", "in_progress", "done"] as const;
export type TaskStage = (typeof taskStages)[number];

export function taskStage(search: string): TaskStage {
  const stage = new URLSearchParams(search).get("stage");
  return taskStages.find((key) => key === stage) ?? "all";
}

export function taskStageUrl(search: string, stage: TaskStage) {
  const params = new URLSearchParams(search);
  if (stage === "all") params.delete("stage");
  else params.set("stage", stage);
  return withTaskQuery(routes.tasks(), params.toString(), null);
}

/** Old bookmarks open the same review on the board, including global scope. */
export function canonicalWorkUrl(pathname: string, search: string, project: string | null) {
  if (pathname !== routes.work()) return null;
  const params = new URLSearchParams(search);
  if (params.get("view") === "inbox") {
    const scope = params.get("project") ?? project ?? "";
    const target = new URLSearchParams({ project: scope, stage: "in_review" });
    const task = params.get("taskReview");
    if (task) target.set("task", task);
    return routes.tasks() + "?" + target;
  }
  if (project === null || params.has("project")) return null;
  params.set("project", project);
  return pathname + "?" + params.toString();
}

export function switchedStudioAction(
  section: string,
  review: boolean,
  project: string,
): StudioAction {
  if (review) return "changes";
  if (section === "tasks") return "tasks";
  if (project && (section === "chat" || section === "projects")) return section;
  // An unscoped /chat restores its last conversation. "All projects" is an
  // explicit directory selection and therefore needs the global work view.
  return "work";
}

/** A personal agent space or DM isn't a project and never becomes the next project by accident. */
export function resolveStudioScope(args: {
  pathname: string;
  search: string;
  workspace: string | null;
  projectPage: string | null;
  known: readonly { id: string }[];
  remembered: string | null;
}) {
  const known = (id: string | null) => args.known.some((p) => p.id === id);
  const requested = new URLSearchParams(args.search).get("project");
  if ((args.pathname === "/work" || args.pathname === "/tasks") && requested !== null)
    return requested;
  if (known(args.workspace)) return args.workspace;
  if (known(args.projectPage)) return args.projectPage;
  if (args.remembered === "" || known(args.remembered)) return args.remembered;
  return args.known[0]?.id ?? null;
}

export interface ProjectStudio {
  projects: readonly { id: string; name: string }[];
  project: string | null;
  chats: readonly { id: string; title: string }[];
  channel: string | null;
  chatsPending: boolean;
  chatsFailed: boolean;
  retryChats(): void;
  openChannel(id: string): void;
  pending: boolean;
  failed: boolean;
  review: boolean;
  automation: boolean;
  open(action: StudioAction): void;
  changeProject(project: string): void;
}
