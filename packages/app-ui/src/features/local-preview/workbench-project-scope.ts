import { useLayoutEffect } from "react";
import { matchPath, useLocation } from "react-router-dom";
import { useLocalPreview } from "./local-preview-context";

/** Do not use the sidebar's remembered project on an unscoped route or a DM. */
export function workbenchProjectScope(
  pathname: string,
  search: string,
  workspace: string | null,
  projects: readonly { id: string }[],
) {
  const requested =
    matchPath("/projects/:id", pathname)?.params.id ??
    (pathname === "/tasks" || pathname === "/work"
      ? new URLSearchParams(search).get("project")
      : workspace);
  return requested && projects.some(({ id }) => id === requested) ? requested : null;
}

export function useWorkbenchProjectScope(
  workspace: string | null,
  projects: readonly { id: string }[],
) {
  const { pathname, search } = useLocation();
  const project = workbenchProjectScope(pathname, search, workspace, projects);
  const setProject = useLocalPreview()?.setProject;
  useLayoutEffect(() => {
    setProject?.(project);
  }, [project, setProject, pathname]);
}
