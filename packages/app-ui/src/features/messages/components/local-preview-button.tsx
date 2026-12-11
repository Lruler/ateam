import { isPreviewFilePath, parseLocalPreviewUrl } from "@silverhand/shared";
import { t } from "@/lib/i18n";
import { useLocalPreview } from "@/features/local-preview/local-preview-context";

export function LocalPreviewButton({
  href,
  filePath = false,
}: {
  href: string | undefined;
  filePath?: boolean;
}) {
  const url = parseLocalPreviewUrl(href);
  const preview = useLocalPreview();
  if (!preview) return null;
  const localPath = filePath && href && isPreviewFilePath(href) ? href : null;
  if (!url && !localPath) return null;

  const label = url
    ? t("messages.openLocalPreview", { url: url.href })
    : t("messages.viewFile", { file: localPath! });
  return (
    <button
      type="button"
      className="local-preview-button"
      aria-label={label}
      title={label}
      onClick={(event) => {
        event.stopPropagation();
        if (url) preview.open(url.href, event.currentTarget);
        else if (localPath) void preview.pickFile(event.currentTarget, localPath);
      }}
    >
      {t("messages.localPreview")}
    </button>
  );
}
