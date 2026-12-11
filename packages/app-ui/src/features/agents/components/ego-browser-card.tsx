import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  BrowserProfileChoice,
  EgoBrowserSetupAction,
  EgoBrowserSetupCapability,
} from "@silverhand/client";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/input";
import { GlobeIcon, SpinnerIcon } from "@/icons";
import { t } from "@/lib/i18n";
import { getPlatform } from "@/platform";

const statusKey = ["local-ego-browser"] as const;

export function EgoBrowserCard(): JSX.Element | null {
  const setup = getPlatform().egoBrowserSetup;
  return setup ? <LocalEgoBrowserCard setup={setup} /> : null;
}

function LocalEgoBrowserCard({ setup }: { setup: EgoBrowserSetupCapability }): JSX.Element | null {
  const heading = useId();
  const queryClient = useQueryClient();
  const [profiles, setProfiles] = useState<BrowserProfileChoice[] | null>(null);
  const [chromeProfiles, setChromeProfiles] = useState<BrowserProfileChoice[] | null>(null);
  const [profileId, setProfileId] = useState("");
  const [chromeProfileId, setChromeProfileId] = useState("");
  const [importNeedsRefresh, setImportNeedsRefresh] = useState(false);
  const status = useQuery({
    queryKey: statusKey,
    queryFn: () => setup({ type: "status" }),
    retry: false,
  });
  const action = useMutation({
    mutationFn: setup,
    onSuccess(result, input) {
      queryClient.setQueryData(statusKey, result);
      if (result.profiles) {
        setProfiles(result.profiles);
        setImportNeedsRefresh(false);
        setProfileId(
          (previous) =>
            result.importedProfileId ??
            (result.profiles?.some((profile) => profile.id === previous)
              ? previous
              : (result.profileId ?? "")),
        );
      }
      if (result.chromeProfiles) {
        setChromeProfiles(result.chromeProfiles);
        setChromeProfileId((previous) =>
          result.chromeProfiles?.some((profile) => profile.id === previous) ? previous : "",
        );
      }
      if (input.type === "import") {
        setChromeProfiles(null);
        setChromeProfileId("");
        if (result.importedProfileId && !result.profiles) {
          setProfileId(result.importedProfileId);
          setProfiles(null);
          setImportNeedsRefresh(true);
        }
      }
    },
  });

  if (status.isPending || status.data?.supported === false) return null;

  const state = status.data;
  const busy = action.isPending;
  const run = (input: EgoBrowserSetupAction) => action.mutate(input);
  const error = action.error ?? (state ? null : status.error);
  const defaultsToEgo = state?.defaultBrowser === "ego";
  const missingRuntime = state?.enabled && !state.installed;
  const needsRecovery = state?.selectionInvalid || missingRuntime;
  const statusLabel = state?.selectionInvalid
    ? t("agents.egoBrowserSelectionInvalid")
    : missingRuntime
      ? t("agents.egoBrowserRuntimeMissing")
      : state?.enabled
        ? t("agents.egoBrowserDefault")
        : state
          ? t(defaultsToEgo ? "agents.egoBrowserSetupRequired" : "agents.egoBrowserChromeDefault")
          : t("agents.egoBrowserScope");
  const reloadImportedProfile =
    importNeedsRefresh || Boolean(state?.importedProfileId && !state.profiles);
  const feedback = reloadImportedProfile
    ? t("agents.egoBrowserImportedRefresh")
    : action.isSuccess
      ? action.variables?.type === "prepare"
        ? t("agents.egoBrowserPrepared")
        : action.variables?.type === "import"
          ? t("agents.egoBrowserImported")
          : null
      : null;

  return (
    <section
      className="rounded-xl border border-border-subtle bg-bg-floating p-4"
      aria-labelledby={heading}
      aria-busy={busy || undefined}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2">
          <GlobeIcon className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden="true" />
          <div>
            <h3 id={heading} className="text-sm font-semibold text-text-primary">
              {t("agents.egoBrowserTitle")}
            </h3>
            <p
              className={`mt-1 text-xs ${needsRecovery ? "text-error" : "text-text-muted"}`}
              role={needsRecovery ? "alert" : "status"}
            >
              {statusLabel}
            </p>
          </div>
        </div>
        {defaultsToEgo || state?.selectionInvalid ? (
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => run({ type: "select", profileId: null })}
          >
            {state?.selectionInvalid
              ? t("agents.egoBrowserResetToChrome")
              : t("agents.egoBrowserUseChrome")}
          </Button>
        ) : null}
      </div>

      {state ? (
        <div className="mt-3 flex flex-wrap gap-2">
          {!state.installed ? (
            <Button
              variant="primary"
              size="sm"
              disabled={busy}
              onClick={() => run({ type: "prepare" })}
            >
              {t("agents.egoBrowserPrepare")}
            </Button>
          ) : (
            <>
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => run({ type: "prepare" })}
              >
                {t("agents.egoBrowserOpen")}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => run({ type: "profiles" })}
              >
                {reloadImportedProfile
                  ? t("agents.egoBrowserReloadProfiles")
                  : t("agents.egoBrowserLoadProfiles")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => run({ type: "chrome-profiles" })}
              >
                {t("agents.egoBrowserImportFromChrome")}
              </Button>
            </>
          )}
        </div>
      ) : (
        <Button className="mt-3" variant="outline" size="sm" onClick={() => void status.refetch()}>
          {t("common.retry")}
        </Button>
      )}

      {state?.installed && profiles ? (
        profiles.length ? (
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <ProfilePicker
              label={t("agents.egoBrowserProfile")}
              profiles={profiles}
              value={profileId}
              disabled={busy}
              onChange={setProfileId}
            />
            <Button
              variant="primary"
              size="sm"
              disabled={
                busy ||
                !profiles.some((profile) => profile.id === profileId) ||
                (state.enabled && state.profileId === profileId)
              }
              onClick={() => run({ type: "select", profileId })}
            >
              {t("agents.egoBrowserUseForTasks")}
            </Button>
          </div>
        ) : (
          <p className="mt-3 text-xs text-text-muted">{t("agents.egoBrowserNoProfiles")}</p>
        )
      ) : null}

      {state?.installed && chromeProfiles ? (
        chromeProfiles.length ? (
          <div className="mt-3 border-t border-border-subtle pt-3">
            <div className="flex flex-wrap items-end gap-2">
              <ProfilePicker
                label={t("agents.egoBrowserChromeProfile")}
                profiles={chromeProfiles}
                value={chromeProfileId}
                disabled={busy}
                onChange={setChromeProfileId}
              />
              <Button
                variant="outline"
                size="sm"
                disabled={busy || !chromeProfileId}
                onClick={() => run({ type: "import", profileId: chromeProfileId })}
              >
                {t("agents.egoBrowserImport")}
              </Button>
            </div>
            <p className="mt-2 text-xs text-text-muted">{t("agents.egoBrowserImportDetails")}</p>
          </div>
        ) : (
          <p className="mt-3 text-xs text-text-muted">{t("agents.egoBrowserNoChromeProfiles")}</p>
        )
      ) : null}

      {busy ? (
        <p className="mt-3 flex items-center gap-2 text-xs text-text-muted" role="status">
          <SpinnerIcon className="size-3.5" aria-hidden="true" />
          {action.variables?.type === "import"
            ? t("agents.egoBrowserImporting")
            : t("agents.egoBrowserWorking")}
        </p>
      ) : feedback ? (
        <p className="mt-3 text-xs text-text-muted" role="status">
          {feedback}
        </p>
      ) : null}
      {error ? (
        <p className="mt-3 break-words text-xs text-error" role="alert">
          {setupError(error)}
        </p>
      ) : null}
    </section>
  );
}

function ProfilePicker({
  label,
  profiles,
  value,
  disabled,
  onChange,
}: {
  label: string;
  profiles: BrowserProfileChoice[];
  value: string;
  disabled: boolean;
  onChange: (id: string) => void;
}): JSX.Element {
  const id = useId();
  return (
    <div className="flex w-full min-w-0 max-w-64 flex-col gap-1.5 sm:w-48">
      <Label htmlFor={id}>{label}</Label>
      <select
        id={id}
        value={value}
        disabled={disabled}
        className="h-7 min-w-0 rounded-(--control-radius) border border-border bg-bg-floating px-2 text-xs text-text-primary focus-outline disabled:cursor-not-allowed disabled:opacity-50"
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="" disabled>
          {t("agents.egoBrowserChooseProfile")}
        </option>
        {profilePickerOptions(profiles).map((profile) => (
          <option key={profile.id} value={profile.id}>
            {profile.name}
          </option>
        ))}
      </select>
    </div>
  );
}

export function profilePickerOptions(profiles: BrowserProfileChoice[]): BrowserProfileChoice[] {
  const counts = new Map<string, number>();
  for (const profile of profiles) {
    const name = profile.name.trim();
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return profiles.map(({ id, name: rawName }) => {
    const name = rawName.trim();
    return { id, name: !name ? id : (counts.get(name) ?? 0) > 1 ? `${name} · ${id}` : name };
  });
}

function setupError(error: Error): string {
  const message = error.message.replace(
    /^Error invoking remote method 'ego-browser:setup': (?:Error: )?/,
    "",
  );
  return message || t("agents.egoBrowserError");
}
