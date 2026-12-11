import { useEffect, useState } from "react";
import { getPlatform } from "@/platform";
import { Brandmark } from "@/components/brand/brandmark";
import { SettingsGroup, SettingsPage, SettingsRow, SettingsSection } from "./settings-section";
import { t } from "@/lib/i18n";

export function AboutPane(): JSX.Element {
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void getPlatform()
      .getAppVersion?.()
      .then((value) => {
        if (!cancelled && value) setVersion(value);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <SettingsPage>
      <SettingsSection label={t("settings.sections.about")}>
        <SettingsGroup>
          <SettingsRow>
            <div className="flex items-center gap-3">
              <Brandmark className="h-8 w-12 shrink-0" />
              <span className="text-lg font-semibold tracking-tight">Ateam</span>
            </div>
          </SettingsRow>
          {version ? (
            <SettingsRow
              label={t("settings.about.version")}
              control={
                <span className="text-sm tabular-nums text-text-secondary select-text">
                  {version}
                </span>
              }
            />
          ) : null}
        </SettingsGroup>
      </SettingsSection>
    </SettingsPage>
  );
}
