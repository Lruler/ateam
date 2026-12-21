import { SidebarCloseIcon, SidebarOpenIcon } from "@/icons";
import { t } from "@/lib/i18n";
import type { LocalPreview } from "./local-preview-context";
import "./studio-tools.css";

export function WorkbenchSidebarButton({
  preview,
  open = preview.tab !== null,
  onToggle,
}: {
  preview: LocalPreview;
  open?: boolean;
  onToggle?: () => void;
}) {
  const label = t(open ? "messages.workbenchCloseSidebar" : "messages.workbenchOpenSidebar");
  const Icon = open ? SidebarCloseIcon : SidebarOpenIcon;
  return (
    <button
      data-workbench-sidebar-toggle
      type="button"
      aria-label={label}
      aria-expanded={open}
      title={label}
      className="workbench-sidebar-toggle no-drag focus-outline"
      onClick={(event) => {
        if (onToggle) onToggle();
        else if (open) preview.close(false);
        else preview.showTab("files", event.currentTarget);
      }}
    >
      <Icon aria-hidden />
    </button>
  );
}
