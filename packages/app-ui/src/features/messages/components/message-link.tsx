import type { AnchorHTMLAttributes, MouseEvent } from "react";
import { getPlatform } from "@/platform";
import { t } from "@/lib/i18n";
import { toast } from "@/lib/toast";

export function MessageLink({
  href,
  title,
  children,
  ...props
}: AnchorHTMLAttributes<HTMLAnchorElement>) {
  if (!href) return <span>{children}</span>;
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    event.stopPropagation();
    void getPlatform()
      .files.openExternal(href)
      .catch(() => toast.error(t("messages.openLinkFailed")));
  };
  return (
    <a
      {...props}
      href={href}
      className="message-link"
      title={title ? `${title}\n${href}` : href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={open}
      onAuxClick={(event) => {
        if (event.button === 1) open(event);
      }}
    >
      {children}
    </a>
  );
}
