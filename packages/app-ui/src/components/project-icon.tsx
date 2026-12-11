import { FolderIcon } from "@/icons";

export function ProjectIcon(): JSX.Element {
  return (
    <span
      aria-hidden
      className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent"
    >
      <FolderIcon className="size-4" />
    </span>
  );
}
