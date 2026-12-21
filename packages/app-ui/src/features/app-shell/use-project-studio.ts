import { useEffect, useMemo, useRef, useState } from "react";
import { matchPath, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { apiPaths, ProjectSummarySchema } from "@ateam/shared";
import { api } from "@/lib/api";
import { activeProjects, joinedProjectChats } from "@/features/workspaces/project-studio-model";
import { useChannelDetail, useChannelsForWorkspace } from "@/features/workspaces/hooks";
import { routes, useNav, useRouteState } from "@/router";
import {
  canonicalWorkUrl,
  resolveStudioScope,
  scopedStudioUrl,
  switchedStudioAction,
  type StudioAction,
} from "@/navigation/project-studio";

export function useProjectStudio() {
  const loc = useLocation();
  const route = useRouteState();
  const nav = useNav();
  const [remembered, remember] = useState<string | null>(null);
  const lastChat = useRef(new Map<string, string>());
  const directory = useQuery({
    queryKey: ["workspaces", "projects"],
    queryFn: async ({ signal }) =>
      ProjectSummarySchema.array().parse(await api(apiPaths.projects, { signal })),
    retry: false,
  });
  const projects = useMemo(() => activeProjects(directory.data ?? []), [directory.data]);
  const projectPage =
    matchPath("/projects/:id", loc.pathname)?.params.id ??
    (route.memberScope?.kind === "project" ? route.memberScope.id : null);
  const memberChannelId = route.memberScope?.kind === "conversation" ? route.memberScope.id : null;
  const memberChannel = useChannelDetail(memberChannelId);
  const memberWorkspace =
    memberChannel.isSuccess && memberChannel.data.is_member
      ? memberChannel.data.channel.workspace_id
      : null;
  const project = memberChannelId
    ? (projects.find(({ id }) => id === memberWorkspace)?.id ?? null)
    : resolveStudioScope({
        ...loc,
        workspace: route.workspaceId,
        projectPage,
        known: projects,
        remembered,
      });
  useEffect(() => {
    if (project === "" || projects.some((p) => p.id === project)) remember(project);
    if (route.section === "chat" && route.workspaceId && route.channelId)
      lastChat.current.set(route.workspaceId, route.channelId);
  }, [project, projects, route.section, route.workspaceId, route.channelId]);
  useEffect(() => {
    const url = canonicalWorkUrl(loc.pathname, loc.search, project);
    if (url && directory.isSuccess) nav.go(url, { replace: true });
  }, [loc.pathname, loc.search, project, directory.isSuccess, nav.go]);
  const channels = useChannelsForWorkspace(
    project || null,
    !!project && projects.some((p) => p.id === project),
  );
  const chats = project && channels.data ? joinedProjectChats(project, channels.data) : [];
  const review =
    route.section === "work" && new URLSearchParams(loc.search).get("view") === "changes";
  const view = new URLSearchParams(loc.search).get("view");
  const projectView: "inbox" | "rules" | undefined =
    route.section === "work" && ((!!project && view === "rules") || view === "inbox")
      ? view
      : undefined;
  function open(action: StudioAction, scope = memberChannelId ? (project ?? "") : project) {
    if (
      action === "inbox" ||
      action === "rules" ||
      action === "work" ||
      action === "changes" ||
      action === "tasks"
    ) {
      nav.navigate({ kind: "section", tab: "tasks", root: scopedStudioUrl(action, scope) });
    } else if (action === "chat" && scope) {
      const joined =
        scope === project && channels.data ? joinedProjectChats(scope, channels.data) : [];
      const channel = joined.find((c) => c.id === lastChat.current.get(scope)) ?? joined[0];
      nav.navigate({
        kind: "section",
        tab: "chat",
        root: channel ? routes.chatChannel(scope, channel.id) : routes.chatWorkspace(scope),
      });
    } else if (action === "chat") nav.toChat();
    else if (action === "projects") {
      nav.navigate({
        kind: "section",
        tab: "me",
        root: scope ? routes.project(scope) : routes.projects(),
      });
    } else if (action === "activity") nav.toActivity();
    else nav.toUtilitySection(action);
  }
  return {
    projects,
    projectCatalog: directory.data,
    project,
    chats,
    channel: route.section === "chat" ? route.channelId : null,
    chatsPending: !!project && channels.isPending,
    chatsFailed: !!project && channels.isError,
    retryChats: () => {
      void channels.refetch();
    },
    openChannel: (id: string) => {
      if (project && chats.some((c) => c.id === id))
        nav.navigate({ kind: "section", tab: "chat", root: routes.chatChannel(project, id) });
    },
    pending: directory.isPending || (!!memberChannelId && memberChannel.isPending),
    failed: directory.isError,
    review,
    projectView,
    open,
    changeProject: (id: string) => {
      remember(id);
      open(id && projectView ? projectView : switchedStudioAction(route.section, review, id), id);
    },
  };
}
