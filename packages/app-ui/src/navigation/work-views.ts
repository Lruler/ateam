/** The workbench groups destinations. Each keeps its own URL and access rules. */
export const workViews = ["work", "tasks", "projects"] as const;
export type WorkView = (typeof workViews)[number];
export function isWorkView(section: string): section is WorkView {
  return workViews.some((view) => view === section);
}

/** A work view can open from a notification or from Me's legacy project history. */
export function isWorkPath(pathname: string): boolean {
  return isWorkView(pathname.split("/")[1] ?? "");
}
