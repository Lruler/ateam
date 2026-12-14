import type { RuntimeKind } from "@ateam/shared";
import {
  supportsRuntimeModels,
  type useRuntimeModels,
} from "@/features/computers/hooks/use-runtime-models";
import { RefreshIcon } from "@/icons";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/cn";

export function RuntimeModelStatus({
  runtime,
  catalog,
}: {
  runtime: RuntimeKind;
  catalog: Pick<
    ReturnType<typeof useRuntimeModels>,
    "enabled" | "isFetching" | "isError" | "hasLoaded" | "suggestions" | "refresh"
  >;
}): JSX.Element | null {
  if (!supportsRuntimeModels(runtime)) return null;
  const message = !catalog.enabled
    ? t("agents.modelsChooseComputer")
    : catalog.isFetching
      ? t("agents.modelsLoading")
      : catalog.isError
        ? t("agents.modelsUnavailable")
        : catalog.hasLoaded && catalog.suggestions.length === 0
          ? t("agents.modelsEmpty")
          : t("agents.modelsFromComputer");
  return (
    <div className="flex items-start justify-between gap-2">
      <p aria-live="polite" className="text-xs text-text-muted">
        {message}
      </p>
      <button
        type="button"
        onClick={() => void catalog.refresh()}
        disabled={!catalog.enabled || catalog.isFetching}
        aria-label={t("agents.refreshModels")}
        title={t("agents.refreshModels")}
        className="inline-flex size-5 shrink-0 items-center justify-center text-text-muted hover:text-text-primary disabled:opacity-50"
      >
        <RefreshIcon className={cn("size-3.5", catalog.isFetching && "animate-spin")} />
      </button>
    </div>
  );
}
