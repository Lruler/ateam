import { SkeletonBlock as Block, SkeletonRegion as Region } from "@/components/layout/skeleton";
import { useProfileHeroSize } from "./use-profile-hero-size";
import { ProfileFact, ProfileFactBand } from "./profile-summary-sections";
import { ClockIcon, ComputerIcon, ProfileCardIcon } from "@/icons";
import { AVATAR_PX } from "@/components/avatar-scale";
import { t } from "@/lib/i18n";

export function ProfileSkeleton({ agent = false }: { agent?: boolean }): JSX.Element {
  return agent ? <AgentProfileSkeleton /> : <HumanProfileSkeleton />;
}

function HumanProfileSkeleton(): JSX.Element {
  const { profileRef, compactHero } = useProfileHeroSize();
  const avatarSize = compactHero ? AVATAR_PX.profileCompact : AVATAR_PX.profile;
  return (
    <Region label={t("profile.loadingProfile")} className="human-profile-content">
      <div ref={profileRef} data-profile-layout className="mx-auto flex flex-col gap-6">
        <div className="agent-profile-hero" data-compact={compactHero}>
          <div style={{ width: avatarSize, height: avatarSize }} className="shrink-0">
            <div className="size-full rounded-(--avatar-radius) bg-bg-elevated" />
          </div>
          <div className="agent-profile-hero-fields min-w-0 flex-1">
            <Block className="h-5 w-2/5" />
            <Block className="h-3 w-24" />
          </div>
        </div>
        <ProfileFactBand>
          <ProfileFact icon={<ProfileCardIcon className="size-3.5" />} label="ID">
            <span className="inline-block h-2.5 w-28 max-w-full rounded bg-bg-elevated" />
          </ProfileFact>
          <ProfileFact icon={<ClockIcon className="size-3.5" />} label={t("profile.created")}>
            <span className="inline-block h-2.5 w-16 max-w-full rounded bg-bg-elevated" />
          </ProfileFact>
        </ProfileFactBand>
      </div>
    </Region>
  );
}

function AgentProfileSkeleton(): JSX.Element {
  return (
    <Region label={t("profile.loadingAgent")} className="agent-section-scroll">
      <div data-agent-profile className="agent-detail-column flex flex-col gap-6">
        <div className="agent-profile-identity">
          <div
            style={{ width: AVATAR_PX.xl, height: AVATAR_PX.xl }}
            className="shrink-0 rounded-(--avatar-radius) bg-bg-elevated"
          />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <Block className="h-4 w-28 max-w-full" />
            <Block className="h-3 w-20 max-w-full" />
            <Block className="h-3 w-52 max-w-full" />
          </div>
        </div>
        <ProfileFactBand>
          <ProfileFact icon={<ComputerIcon className="size-3.5" />} label={t("profile.computer")}>
            <span className="inline-block h-2.5 w-20 max-w-full rounded bg-bg-elevated" />
          </ProfileFact>
          <ProfileFact
            icon={<span className="size-3.5 rounded bg-bg-elevated" />}
            label={t("profile.session")}
          >
            <span className="inline-block h-2.5 w-20 max-w-full rounded bg-bg-elevated" />
          </ProfileFact>
          <ProfileFact icon={<ClockIcon className="size-3.5" />} label={t("profile.created")}>
            <span className="inline-block h-2.5 w-16 max-w-full rounded bg-bg-elevated" />
          </ProfileFact>
          <ProfileFact icon={<ProfileCardIcon className="size-3.5" />} label="ID">
            <span className="inline-block h-2.5 w-28 max-w-full rounded bg-bg-elevated" />
          </ProfileFact>
        </ProfileFactBand>
        <div className="agent-profile-projects">
          <Block className="h-4 w-24" />
          <Block className="h-7 w-40 max-w-full" />
        </div>
      </div>
    </Region>
  );
}
