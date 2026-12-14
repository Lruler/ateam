import { useId } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { EgoBrowserSetupCapability } from "@ateam/client";
import { Button } from "@/components/ui/button";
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
  const status = useQuery({
    queryKey: statusKey,
    queryFn: () => setup({ type: "status" }),
    retry: false,
  });
  const action = useMutation({
    mutationFn: setup,
    onSuccess: (state) => queryClient.setQueryData(statusKey, state),
  });

  const state = status.data;
  if (status.isPending || state?.supported === false) return null;

  const busy = action.isPending;
  const enabling = busy && action.variables?.type === "enable";
  const ready = state?.enabled && state.installed;
  const error = action.error ?? (state ? null : status.error);
  const statusLabel = state?.selectionInvalid
    ? t("agents.egoBrowserSelectionInvalid")
    : ready
      ? t("agents.egoBrowserDefault")
      : state?.enabled
        ? t("agents.egoBrowserRuntimeMissing")
        : state?.defaultBrowser === "chrome"
          ? t("agents.egoBrowserChromeDefault")
          : t("agents.egoBrowserSetupRequired");

  return (
    <section
      className="rounded-xl border border-border-subtle bg-bg-floating p-4"
      aria-labelledby={heading}
      aria-busy={busy || undefined}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2">
          <GlobeIcon className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden="true" />
          <div>
            <h3 id={heading} className="text-sm font-semibold text-text-primary">
              {t("agents.egoBrowserTitle")}
            </h3>
            {state ? (
              <p className="mt-1 text-xs text-text-muted" role="status">
                {statusLabel}
              </p>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {state?.defaultBrowser === "ego" ? (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => action.mutate({ type: "use-chrome" })}
            >
              {t("agents.egoBrowserUseChrome")}
            </Button>
          ) : null}
          {state && !ready ? (
            <Button
              variant="primary"
              size="sm"
              disabled={busy}
              onClick={() => action.mutate({ type: "enable" })}
            >
              {enabling ? <SpinnerIcon className="size-3.5" aria-hidden="true" /> : null}
              {enabling ? t("agents.egoBrowserEnabling") : t("agents.egoBrowserEnable")}
            </Button>
          ) : null}
          {!state ? (
            <Button variant="outline" size="sm" onClick={() => void status.refetch()}>
              {t("common.retry")}
            </Button>
          ) : null}
        </div>
      </div>
      {error ? (
        <p className="mt-3 break-words text-xs text-error" role="alert">
          {setupError(error)}
        </p>
      ) : null}
    </section>
  );
}

function setupError(error: Error): string {
  const message = error.message.replace(
    /^Error invoking remote method 'ego-browser:setup': (?:Error: )?/,
    "",
  );
  return message || t("agents.egoBrowserError");
}
