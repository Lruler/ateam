import { useRef, useState } from "react";
import * as Select from "@radix-ui/react-select";
import { ChevronDownIcon } from "@/icons";
import { useDialogBoundary } from "@/components/ui/dialog";
import {
  FILTER_SELECT_CONTENT_CLASS,
  FILTER_SELECT_TRIGGER_CLASS,
  FilterSelectItem,
} from "@/components/ui/filter-select";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";

/** null = driver default, undefined = awaiting a choice, string = model ID.
 * An empty string is an unfinished manual entry, never an implicit default. */
export type ModelSelection = string | null | undefined;

const DEFAULT_OPTION = "driver-default";
const MANUAL_OPTION = "manual";
const MODEL_PREFIX = "model:";

/** All runtimes share the same explicit picker, including those with no known
 * models. Suggestions may refresh without changing the selection or interrupting
 * manual entry. Key by runtime at the caller to reset the manual-entry UI. */
export function ModelSelect({
  id,
  value,
  suggestions,
  modelNames,
  onChange,
  ariaLabel,
  className,
}: {
  id: string;
  value: ModelSelection;
  suggestions: readonly string[];
  modelNames?: Readonly<Record<string, string>>;
  onChange: (value: string | null) => void;
  ariaLabel?: string;
  className?: string;
}): JSX.Element {
  const boundary = useDialogBoundary();
  const [manual, setManual] = useState(value === "");
  const inputRef = useRef<HTMLInputElement>(null);
  const focusManualInput = useRef(false);
  // A persisted custom ID remains selectable even if it isn't in the current
  // host's suggestions (or its model probe hasn't finished yet).
  const models = Array.from(
    new Set([
      ...suggestions.filter((model) => model.trim().length > 0),
      ...(typeof value === "string" && value.trim() ? [value] : []),
    ]),
  );
  const selected = manual
    ? MANUAL_OPTION
    : value === null
      ? DEFAULT_OPTION
      : value === undefined
        ? ""
        : MODEL_PREFIX + value;
  const displayName = (id: string) =>
    modelNames && Object.hasOwn(modelNames, id) ? modelNames[id] : id;
  const label = manual
    ? t("agents.enterCustomModel")
    : value === null
      ? t("agents.useDriverDefault")
      : value
        ? displayName(value)
        : value;

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Select.Root
        value={selected}
        onValueChange={(next) => {
          if (next === MANUAL_OPTION) {
            setManual(true);
            focusManualInput.current = true;
            onChange(value ?? "");
          } else {
            setManual(false);
            onChange(next === DEFAULT_OPTION ? null : next.slice(MODEL_PREFIX.length));
          }
        }}
      >
        <Select.Trigger
          id={id}
          aria-label={ariaLabel ?? t("agents.model")}
          className={cn(FILTER_SELECT_TRIGGER_CLASS, "text-sm", className)}
        >
          <span className="truncate">
            <Select.Value placeholder={t("agents.selectModel")}>{label}</Select.Value>
          </span>
          <Select.Icon asChild>
            <ChevronDownIcon className="size-3.5 shrink-0 text-text-muted" />
          </Select.Icon>
        </Select.Trigger>
        <Select.Portal container={boundary ?? undefined}>
          <Select.Content
            position="popper"
            sideOffset={4}
            collisionBoundary={boundary ?? undefined}
            className={FILTER_SELECT_CONTENT_CLASS}
            onCloseAutoFocus={(event) => {
              if (!focusManualInput.current) return;
              event.preventDefault();
              focusManualInput.current = false;
              inputRef.current?.focus();
            }}
          >
            <Select.Viewport className="p-1">
              <FilterSelectItem value={DEFAULT_OPTION}>
                {t("agents.useDriverDefault")}
              </FilterSelectItem>
              {models.map((model) => (
                <FilterSelectItem key={model} value={MODEL_PREFIX + model}>
                  {displayName(model)}
                </FilterSelectItem>
              ))}
              <FilterSelectItem value={MANUAL_OPTION}>
                {t("agents.enterCustomModel")}
              </FilterSelectItem>
            </Select.Viewport>
          </Select.Content>
        </Select.Portal>
      </Select.Root>
      {manual ? (
        <Input
          ref={inputRef}
          id={`${id}-custom`}
          aria-label={t("agents.customModelId")}
          placeholder={t("agents.customModelId")}
          value={value ?? ""}
          onChange={(event) => onChange(event.target.value)}
          required
          autoComplete="off"
          spellCheck={false}
          className={cn("h-8", className)}
        />
      ) : null}
    </div>
  );
}
