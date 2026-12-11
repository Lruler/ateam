import { useMemo, useState } from "react";
import { AVATAR_PX } from "@/components/avatar-scale";
import { AgentAvatar } from "@/components/agent-avatar";
import { UserAvatar } from "@/components/user-avatar";
import { Input } from "@/components/ui/input";
import { useAgentAvatarObjectUrls } from "@/features/agents/hooks/avatar-hooks";
import { CheckIcon } from "@/icons";
import { t } from "@/lib/i18n";
import {
  candidateDisplayName,
  candidateHandle,
  candidateKey,
  matchesCandidate,
  normalizeMemberQuery,
  type MemberCandidate,
} from "./member-search";

export function ProjectMemberChoices({
  label,
  candidates,
  selected,
  unavailable,
  change,
}: {
  label: string;
  candidates: MemberCandidate[];
  selected: MemberCandidate[];
  unavailable: MemberCandidate[];
  change: (selected: MemberCandidate[]) => void;
}) {
  const [search, setSearch] = useState("");
  const people = useMemo(
    () => candidates.map((c) => (c.kind === "human" ? c.user : c.agent)),
    [candidates],
  );
  const avatars = useAgentAvatarObjectUrls(people);
  const selectedKeys = new Set(selected.map(candidateKey));
  const unavailableKeys = new Set(unavailable.map(candidateKey));
  const query = normalizeMemberQuery(search);
  // A selected person remains removable even when filtered out or no longer eligible.
  const matches = [
    ...unavailable,
    ...candidates.filter((c) => selectedKeys.has(candidateKey(c)) || matchesCandidate(c, query)),
  ];
  const total = unavailable.length + candidates.length;
  const counts = new Map<string, number>();
  for (const candidate of candidates) {
    const name = candidateDisplayName(candidate);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return (
    <fieldset className="project-field">
      <legend className="project-label">
        {label}
        {total > 0 && (
          <span className="ml-1 font-normal tabular-nums text-text-muted">
            ({selected.length} / {total})
          </span>
        )}
      </legend>
      {candidates.length > 8 && (
        <Input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label={t("projects.searchMembers")}
          placeholder={t("projects.searchMembers")}
        />
      )}
      {!matches.length ? (
        <p className="project-muted">{t("projects.noMatches")}</p>
      ) : (
        <div className="project-member-choices">
          {matches.map((c) => {
            const key = candidateKey(c),
              name = candidateDisplayName(c),
              handle = candidateHandle(c),
              checked = selectedKeys.has(key);
            const person = c.kind === "human" ? c.user : c.agent;
            const avatar = avatars.get(person.id) ?? null;
            return (
              <label key={key} title={name + " (@" + handle + ")"}>
                <input
                  type="checkbox"
                  aria-label={name + " (@" + handle + ")"}
                  aria-description={
                    unavailableKeys.has(key) ? t("projects.memberUnavailable") : undefined
                  }
                  checked={checked}
                  onChange={() =>
                    change(
                      checked ? selected.filter((s) => candidateKey(s) !== key) : [...selected, c],
                    )
                  }
                />
                <span className="project-member-chip">
                  {c.kind === "agent" ? (
                    <AgentAvatar
                      runtime={c.agent.runtime}
                      size={AVATAR_PX.sm}
                      avatarObjectUrl={avatar}
                      alt=""
                    />
                  ) : (
                    <UserAvatar size={AVATAR_PX.sm} avatarObjectUrl={avatar} alt="" />
                  )}
                  <span className="truncate">
                    {name}
                    {(counts.get(name) ?? 0) > 1 && <small> @{handle}</small>}
                  </span>
                  {unavailableKeys.has(key) ? (
                    <small>{t("projects.memberUnavailable")}</small>
                  ) : (
                    checked && <CheckIcon className="size-3 shrink-0" aria-hidden />
                  )}
                </span>
              </label>
            );
          })}
        </div>
      )}
      {unavailable.length > 0 && (
        <p role="alert" className="project-error">
          {t("projects.removeUnavailableMembers")}
        </p>
      )}
    </fieldset>
  );
}
