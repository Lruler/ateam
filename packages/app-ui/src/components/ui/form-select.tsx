import { useRef, useState, type AriaAttributes } from "react";
import * as Select from "@radix-ui/react-select";
import { ChevronDownIcon } from "@/icons";
import { useDialogBoundary } from "@/components/ui/dialog";
import {
  FILTER_SELECT_CONTENT_CLASS,
  FILTER_SELECT_TRIGGER_CLASS,
  FilterSelectItem,
} from "@/components/ui/filter-select";
import { cn } from "@/lib/cn";

export interface FormSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

interface FormSelectProps extends AriaAttributes {
  id?: string;
  name?: string;
  value: string;
  options: readonly FormSelectOption[];
  onValueChange: (value: string) => void;
  placeholder?: string;
  /** A selectable empty value, such as "Create a new channel". */
  emptyOption?: string;
  required?: boolean;
  disabled?: boolean;
  className?: string;
}

/** The same Radix behavior and theme tokens as the app's existing filter pickers.
 * Prefix every item value so a real empty option cannot collide with an ID. */
export function FormSelect({
  id,
  name,
  value,
  options,
  onValueChange,
  placeholder,
  emptyOption,
  required,
  disabled,
  className,
  ...aria
}: FormSelectProps): JSX.Element {
  const boundary = useDialogBoundary();
  const trigger = useRef<HTMLButtonElement>(null);
  const [invalid, setInvalid] = useState(false);
  const selected = value !== "" || emptyOption !== undefined ? `option:${value}` : "";
  const label =
    value === "" ? emptyOption : options.find((option) => option.value === value)?.label;
  const change = (next: string) => {
    setInvalid(false);
    onValueChange(next);
  };

  return (
    <>
      {/* Keep native form values and validation independent of the menu's encoding.
          Radix's internal empty selection can otherwise default to its first item. */}
      <select
        aria-hidden
        tabIndex={-1}
        className="sr-only"
        name={name}
        value={value}
        required={required}
        disabled={disabled}
        onChange={(event) => change(event.target.value)}
        onInvalid={(event) => {
          event.preventDefault();
          setInvalid(true);
          trigger.current?.focus();
        }}
      >
        <option value="">{emptyOption ?? placeholder}</option>
        {value && !options.some((option) => option.value === value) && (
          <option value={value}>{value}</option>
        )}
        {options.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled}>
            {option.label}
          </option>
        ))}
      </select>
      <Select.Root
        value={selected}
        onValueChange={(next) => change(next.slice("option:".length))}
        disabled={disabled}
      >
        <Select.Trigger
          {...aria}
          ref={trigger}
          id={id}
          aria-required={required}
          aria-invalid={aria["aria-invalid"] ?? (invalid && required && !value ? true : undefined)}
          className={cn(
            FILTER_SELECT_TRIGGER_CLASS,
            "h-9 min-w-0 text-sm disabled:cursor-not-allowed disabled:opacity-50",
            className,
          )}
        >
          <span className="min-w-0 truncate">
            <Select.Value placeholder={placeholder}>{label ?? (value || undefined)}</Select.Value>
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
            className={cn(
              FILTER_SELECT_CONTENT_CLASS,
              "max-w-[var(--radix-select-content-available-width)]",
            )}
          >
            <Select.Viewport className="p-1">
              {emptyOption !== undefined && (
                <FilterSelectItem value="option:">{emptyOption}</FilterSelectItem>
              )}
              {options.map((option) => (
                <FilterSelectItem
                  key={option.value}
                  value={`option:${option.value}`}
                  disabled={option.disabled}
                >
                  {option.label}
                </FilterSelectItem>
              ))}
            </Select.Viewport>
          </Select.Content>
        </Select.Portal>
      </Select.Root>
    </>
  );
}
