import { buildTaskOpenUrl, routes } from "@/router";

export type StudioAction =
  | "work"
  | "inbox"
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
  action: "work" | "tasks" | "changes" | "inbox" | "rules",
  project: string | null,
) {
  const params = new URLSearchParams();
  if (project !== null) params.set("project", project);
  if (action === "changes" || action === "inbox" || (project && action === "rules"))
    params.set("view", action);
  const search = params.toString();
  return (action === "tasks" ? routes.tasks() : routes.work()) + (search ? `?${search}` : "");
}

/** Entering a task from a project lands on that project's board when dismissed. */
export function studioTaskUrl(project: string | null, taskId: string) {
  const params = new URLSearchParams();
  if (project !== null) params.set("project", project);
  return buildTaskOpenUrl(routes.tasks(), params.toString(), taskId);
}

/** Resolve an unscoped Work link only after we know the viewer's project.
 * Replace it in place so back, refresh and sharing use the identical scope. */
export function canonicalWorkUrl(pathname: string, search: string, project: string | null) {
  const params = new URLSearchParams(search);
  if (pathname !== routes.work() || project === null || params.has("project")) return null;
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
  projectView?: "inbox" | "rules";
  open(action: StudioAction): void;
  changeProject(project: string): void;
}
