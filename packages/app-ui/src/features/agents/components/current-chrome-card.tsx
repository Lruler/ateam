import { GlobeIcon } from "@/icons";
import { t } from "@/lib/i18n";

/** Default host capability, independent of private profile MCP configuration. */
export function CurrentChromeCard(): JSX.Element {
  return (
    <section
      className="rounded-xl border border-border-subtle bg-bg-floating p-4"
      aria-label={t("agents.browserUseTitle")}
    >
      <div className="flex items-start gap-2">
        <GlobeIcon className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden="true" />
        <div>
          <h3 className="text-sm font-semibold text-text-primary">{t("agents.browserUseTitle")}</h3>
          <p className="mt-1 text-xs text-text-muted" role="status">
            {t("agents.browserUseDefault")}
          </p>
        </div>
      </div>
      <p className="mt-3 text-sm text-text-secondary">{t("agents.browserUseDescription")}</p>
      <details className="mt-2 text-xs text-text-muted">
        <summary className="w-fit cursor-pointer rounded-sm py-1 focus-outline">
          {t("agents.browserUseConnectionHelp")}
        </summary>
        <ol className="mt-2 list-inside list-decimal space-y-1">
          <li>{t("agents.browserUsePrepare")}</li>
          <li>
            {t("agents.browserUseNamedSetup")}{" "}
            <code className="select-all">ateam browser chrome-setup</code>
          </li>
          <li>{t("agents.browserUseAuthorize")}</li>
        </ol>
        <p className="mt-2">{t("agents.browserUseStatus")}</p>
      </details>
    </section>
  );
}
