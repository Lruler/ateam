import { AVATAR_PX } from "@/components/avatar-scale";
import { AgentAvatar } from "@/components/agent-avatar";
import { useWorkspaceMemberLists } from "@/features/workspaces/hooks";
import { useAgentAvatarObjectUrls } from "@/features/agents/hooks/avatar-hooks";
import { t } from "@/lib/i18n";
import { scopedStudioUrl } from "@/navigation/project-studio";
import { useNav } from "@/router";
import { useLocation } from "react-router-dom";

export function ProjectMemberShortcuts({ project }: { project: string }) {
  const nav = useNav();
  const { pathname, search } = useLocation();
  const params = new URLSearchParams(search);
  const selected =
    pathname === "/work" && params.get("project") === project ? params.get("member") : null;
  const members = useWorkspaceMemberLists(project);
  const roster = (members.isError ? [] : (members.data?.agents ?? [])).slice(0, 5);
  const avatars = useAgentAvatarObjectUrls(roster);
  if (!roster.length) return null;
  return (
    <section className="studio-roster" aria-label={t("ui.studio.membersTitle")}>
      <h2>
        {t("ui.studio.membersTitle")} <span>{members.data?.agents.length}</span>
      </h2>
      {roster.map((a) => (
        <button
          key={a.id}
          type="button"
          className="studio-action focus-outline"
          aria-current={selected === a.id ? "page" : undefined}
          onClick={() =>
            nav.go(scopedStudioUrl("work", project) + "&member=" + encodeURIComponent(a.id))
          }
        >
          <AgentAvatar
            runtime={a.runtime}
            size={AVATAR_PX.md}
            avatarObjectUrl={avatars.get(a.id)}
            alt=""
          />
          <span dir="auto">{a.display_name || a.name}</span>
          <small>{a.runtime}</small>
        </button>
      ))}
      {(members.data?.agents.length ?? 0) > roster.length && (
        <button
          type="button"
          className="studio-action focus-outline"
          onClick={() => nav.go(scopedStudioUrl("work", project))}
        >
          {t("teamWork.execution")} →
        </button>
      )}
    </section>
  );
}
