import { SpinnerIcon } from "@/icons";
import { cn } from "@/lib/cn";

interface RunSpinnerProps {
  className?: string;
  /** Spoken name for a spinner that stands alone. Omit it when a labelled row
   *  already wraps the glyph so screen readers hear the status once. */
  label?: string;
}

/**
 * The one "an agent is working" glyph, shared by the composer activity line and
 * the conversation title bar so every surface spins the same ring at the same
 * rate. Under `prefers-reduced-motion` the ring holds still, which still reads
 * as in-progress.
 */
export function RunSpinner({ className, label }: RunSpinnerProps) {
  const a11y = label
    ? { role: "img" as const, "aria-label": label }
    : { "aria-hidden": true as const };
  return (
    <SpinnerIcon
      {...a11y}
      className={cn(
        "shrink-0 animate-spin [animation-duration:1.8s] motion-reduce:animate-none",
        className,
      )}
    />
  );
}
