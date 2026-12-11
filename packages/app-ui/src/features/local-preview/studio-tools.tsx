import { useRef, useState } from "react";
import { parseLocalPreviewUrl } from "@silverhand/shared";
import { ArrowUpRightIcon, GlobeIcon, SidebarCloseIcon, SidebarOpenIcon } from "@/icons";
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

export function StudioAddressBar({ initial, preview }: { initial: string; preview: LocalPreview }) {
  const [address, setAddress] = useState(initial),
    [invalid, setInvalid] = useState(false);
  const open = useRef<HTMLButtonElement>(null);
  return (
    <div className="studio-address">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const url = parseLocalPreviewUrl(address.trim());
          if (!url) {
            setInvalid(true);
            return;
          }
          setInvalid(false);
          if (open.current) preview.open(url.href, open.current);
        }}
      >
        <GlobeIcon aria-hidden />
        <input
          type="text"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          aria-label={t("messages.studioAddress")}
          aria-invalid={invalid}
          placeholder="http://localhost:3000"
          value={address}
          onChange={(e) => {
            setAddress(e.target.value);
            setInvalid(false);
          }}
        />
        <button
          ref={open}
          type="submit"
          aria-label={t("messages.studioOpenAddress")}
          title={t("messages.studioOpenAddress")}
        >
          <ArrowUpRightIcon aria-hidden />
        </button>
      </form>
      {invalid && <p role="alert">{t("messages.studioLocalOnly")}</p>}
    </div>
  );
}
