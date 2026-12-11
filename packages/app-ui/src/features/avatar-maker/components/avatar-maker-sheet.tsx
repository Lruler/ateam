import { useEffect } from "react";
import type { RuntimeKind } from "@silverhand/shared";
import { t } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import { useAvatarDesign, type AvatarDesignSubject } from "../hooks/use-avatar-design";
import { editorStartConfig } from "../model/avatar-design-wire";
import { AvatarMakerDialog, type AvatarMakerResult } from "./avatar-maker-dialog";

export interface AvatarMakerSheetProps {
  subject: AvatarDesignSubject;
  runtime?: RuntimeKind;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (result: AvatarMakerResult) => Promise<void>;
}

/** Reopen the saved design, or suggest a portrait for the Agent's runtime. */
export function AvatarMakerSheet({
  subject,
  runtime,
  open,
  onOpenChange,
  onSave,
}: AvatarMakerSheetProps) {
  const design = useAvatarDesign(subject, open);

  useEffect(() => {
    if (open && design.isError && !design.isFetching) {
      toast.error(t("avatarMaker.couldntLoadTheAvatar"));
      onOpenChange(false);
    }
  }, [design.isError, design.isFetching, onOpenChange, open]);

  return (
    <AvatarMakerDialog
      key={subject}
      open={open && design.isSuccess}
      onOpenChange={onOpenChange}
      initialConfig={editorStartConfig(design.data, runtime)}
      runtime={runtime}
      onSave={onSave}
    />
  );
}
