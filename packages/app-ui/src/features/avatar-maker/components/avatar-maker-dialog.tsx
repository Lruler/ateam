import { useState } from "react";
import type { RuntimeKind } from "@silverhand/shared";
import { RandomizeIcon, UndoIcon } from "@/icons";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AVATAR_PORTRAIT_IDS } from "@/lib/agent-portraits";
import { t } from "@/lib/i18n";
import {
  defaultPortraitAvatar,
  shufflePortraitAvatar,
  type PortraitAvatarConfig,
} from "../model/avatar-portraits";
import { renderAvatarPng } from "../model/render-avatar-png";
import { AvatarConfigPreview } from "./avatar-config-preview";
import { PortraitAvatarOptions } from "./portrait-avatar-options";
import "./avatar-maker.css";

export interface AvatarMakerResult {
  config: PortraitAvatarConfig;
  png: File;
}

export interface AvatarMakerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialConfig: PortraitAvatarConfig;
  runtime?: RuntimeKind;
  onSave: (result: AvatarMakerResult) => Promise<void>;
}

export function AvatarMakerDialog({
  open,
  onOpenChange,
  initialConfig,
  runtime,
  onSave,
}: AvatarMakerDialogProps) {
  const [saving, setSaving] = useState(false);

  const save = async (config: PortraitAvatarConfig) => {
    setSaving(true);
    try {
      const png = await renderAvatarPng(config);
      await onSave({ config, png });
      onOpenChange(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => !saving && onOpenChange(nextOpen)}>
      <DialogContent
        data-avatar-maker
        className="max-w-3xl gap-0 p-0"
        cornerBand="top"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus({ preventScroll: true });
        }}
        aria-busy={saving}
        aria-describedby={undefined}
      >
        {open ? (
          <AvatarMakerBody
            initialConfig={initialConfig}
            runtime={runtime}
            saving={saving}
            onCancel={() => onOpenChange(false)}
            onSave={save}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function AvatarMakerBody({
  initialConfig,
  runtime,
  saving,
  onCancel,
  onSave,
}: {
  initialConfig: PortraitAvatarConfig;
  runtime?: RuntimeKind;
  saving: boolean;
  onCancel: () => void;
  onSave: (config: PortraitAvatarConfig) => Promise<void>;
}) {
  const [config, setConfig] = useState(initialConfig);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setError(null);
    try {
      await onSave(config);
    } catch {
      setError(t("avatarMaker.couldntSaveTheAvatar"));
    }
  };

  return (
    <div className="flex min-w-0 flex-col">
      <DialogHeader className="px-5 pt-4 pb-3">
        <DialogTitle>{t("avatarMaker.makeAnAvatar")}</DialogTitle>
      </DialogHeader>

      <div className="avatar-maker-body">
        <div className="avatar-maker-stage">
          <div className="avatar-maker-preview">
            <AvatarConfigPreview config={config} />
          </div>
          <div className="avatar-maker-actions">
            <Button
              variant="neutral"
              size="sm"
              onClick={() => setConfig(shufflePortraitAvatar)}
              disabled={saving || AVATAR_PORTRAIT_IDS.length < 2}
            >
              <RandomizeIcon className="size-3.5" />
              {t("avatarMaker.randomCharacter")}
            </Button>
            <Button
              variant="neutral"
              size="sm"
              onClick={() => setConfig(defaultPortraitAvatar(runtime))}
              disabled={saving}
            >
              <UndoIcon className="size-3.5" />
              {t("avatarMaker.reset")}
            </Button>
          </div>
        </div>

        <PortraitAvatarOptions config={config} onChange={setConfig} disabled={saving} />
      </div>

      <div className="flex items-center justify-end gap-2 px-5 py-3">
        {error ? (
          <p role="alert" className="mr-auto text-xs text-error">
            {error}
          </p>
        ) : null}
        <Button variant="cancel" onClick={onCancel} disabled={saving}>
          {t("common.cancel")}
        </Button>
        <Button variant="primary" onClick={() => void save()} disabled={saving || !config.character}>
          {saving ? t("avatarMaker.saving") : t("avatarMaker.useAvatar")}
        </Button>
      </div>
    </div>
  );
}
