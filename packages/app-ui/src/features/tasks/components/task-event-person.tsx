import { AgentAvatar } from "@/components/agent-avatar";
import { AVATAR_PX } from "@/components/avatar-scale";
import { UserAvatar } from "@/components/user-avatar";
import { t } from "@/lib/i18n";
import { useAgents } from "@/features/agents/hooks/hooks";
import { useAgentAvatarObjectUrl } from "@/features/agents/hooks/avatar-hooks";
import { useUserAvatarObjectUrl } from "@/features/users/avatar-hooks";

/** A person named by a task event (actor or assignee): small avatar + name.
 *  Shared by the activity line and the task's History. */
export type EventPersonRef =
  | { kind: "agent"; id: string; name: string }
  | { kind: "user"; id: string | null; name: string };

export function EventPerson({ person }: { person: EventPersonRef }): JSX.Element {
  if (person.kind === "agent") return <EventAgent id={person.id} name={person.name} />;
  return (
    <span data-task-event-person>
      <EventUserAvatar id={person.id} name={person.name} />
      <span data-task-event-actor>{person.name}</span>
    </span>
  );
}

export function eventAgentLabel(
  snapshot: string,
  id: string,
  live?: { name: string; display_name?: string | null },
) {
  const generated = (s: string) =>
    s === id || /^agent-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s);
  return (
    [live?.display_name, live?.name, snapshot]
      .map((s) => s?.trim())
      .find((s) => s && !generated(s)) || t("messages.unknownAgent")
  );
}

function EventAgent({ id, name }: { id: string; name: string }): JSX.Element {
  const { data: agents } = useAgents();
  const agent = agents?.find((candidate) => candidate.id === id);
  const avatarObjectUrl = useAgentAvatarObjectUrl(agent?.avatar_url);
  const label = eventAgentLabel(name, id, agent);
  return (
    <span data-task-event-person>
      {agent ? (
        <AgentAvatar
          runtime={agent.runtime}
          size={AVATAR_PX.chip}
          avatarObjectUrl={avatarObjectUrl}
          alt={label}
        />
      ) : (
        <UserAvatar size={AVATAR_PX.chip} alt={label} />
      )}
      <span data-task-event-actor>{label}</span>
    </span>
  );
}

function EventUserAvatar({ id, name }: { id: string | null; name: string }): JSX.Element {
  const avatarObjectUrl = useUserAvatarObjectUrl({ userId: id });

  return <UserAvatar size={AVATAR_PX.chip} avatarObjectUrl={avatarObjectUrl} alt={name} />;
}
