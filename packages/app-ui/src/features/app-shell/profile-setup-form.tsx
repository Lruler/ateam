import { useId, useState, type FormEvent } from "react";
import { CompleteEmbeddedProfileSetupInputSchema } from "@silverhand/shared";
import { SpinnerIcon } from "@/icons";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { AuthSplitLayout } from "@/components/brand/auth-split-layout";
import { DraftAvatarCard } from "@/features/avatar-maker/components/draft-avatar-card";
import { useDraftAvatar } from "@/features/avatar-maker/hooks/use-draft-avatar";
import { t } from "@/lib/i18n";

export interface ProfileSetupValues {
  name: string;
  avatar: File | null;
  /** Set when `avatar` was composed in the avatar maker rather than uploaded. */
  design: string | null;
}

export interface ProfileSetupFormProps {
  pending: boolean;
  error: string | null;
  onSubmit: (values: ProfileSetupValues) => void;
  onRetry?: () => void;
}

export function ProfileSetupForm({
  pending,
  error,
  onSubmit,
  onRetry,
}: ProfileSetupFormProps): JSX.Element {
  const id = useId();
  const [name, setName] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const draft = useDraftAvatar();

  const parsed = CompleteEmbeddedProfileSetupInputSchema.safeParse({ name: name.trim() });
  const nameError = submitted && !parsed.success;

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (pending) {
      return;
    }
    setSubmitted(true);
    if (!parsed.success) {
      return;
    }
    const upload = await draft.resolve();
    onSubmit({
      name: parsed.data.name,
      avatar: upload?.file ?? null,
      design: upload?.design ?? null,
    });
  };

  return (
    <AuthSplitLayout>
      <form
        onSubmit={(event) => void submit(event)}
        data-auth-form
        className="flex w-full max-w-90 flex-col gap-4"
        style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
      >
        <h1 className="mb-2 text-3xl font-semibold tracking-tight">
          {t("appShell.profile.setUp")}
        </h1>
        <DraftAvatarCard draft={draft} disabled={pending} />
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-username`} required>
            {t("appShell.handle")}
          </Label>
          <Input
            id={`${id}-username`}
            autoFocus
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            value={name}
            disabled={pending}
            onChange={(event) => setName(event.target.value)}
            aria-invalid={nameError}
            aria-describedby={nameError ? `${id}-username-error` : undefined}
          />
          {nameError ? (
            <p id={`${id}-username-error`} role="alert" className="text-xs text-error">
              {t("appShell.profile.nameFormat")}
            </p>
          ) : null}
        </div>
        {error ? (
          <p role="alert" className="text-xs text-error">
            {error}
          </p>
        ) : null}
        {onRetry ? (
          <Button type="button" variant="primary" className="mt-2 w-full" onClick={onRetry}>
            {t("common.retry")}
          </Button>
        ) : (
          <Button type="submit" variant="primary" className="mt-2 w-full" disabled={pending}>
            {pending ? <SpinnerIcon className="size-4 animate-spin" aria-hidden /> : null}
            {t("common.continue")}
          </Button>
        )}
      </form>
    </AuthSplitLayout>
  );
}
