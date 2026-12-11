import { useId } from "react";
import { AVATAR_PORTRAIT_IDS, AVATAR_PORTRAIT_NAMES, portraitImage } from "@/lib/agent-portraits";
import { t } from "@/lib/i18n";
import type { PortraitAvatarConfig } from "../model/avatar-portraits";

export function PortraitAvatarOptions({
  config,
  onChange,
  disabled,
}: {
  config: PortraitAvatarConfig;
  onChange: (config: PortraitAvatarConfig) => void;
  disabled: boolean;
}) {
  const characterGroup = useId();

  return (
    <div className="avatar-maker-portrait-options">
      <fieldset disabled={disabled}>
        <legend className="avatar-maker-option-legend">{t("avatarMaker.character")}</legend>
        <div className="avatar-maker-character-grid">
          {AVATAR_PORTRAIT_IDS.map((id) => {
            const selected = config.character === id;
            return (
              <label
                key={id}
                className="avatar-maker-character-option"
                data-selected={selected || undefined}
              >
                <input
                  className="sr-only"
                  type="radio"
                  name={characterGroup}
                  checked={selected}
                  onChange={() => onChange({ kind: "portrait", character: id })}
                />
                <img src={portraitImage(id)} alt="" loading="lazy" draggable={false} />
                <span>{AVATAR_PORTRAIT_NAMES[id]}</span>
              </label>
            );
          })}
        </div>
      </fieldset>
    </div>
  );
}
