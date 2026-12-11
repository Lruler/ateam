import { MessageQuoteSchema, type MessageDto, type MessageQuote } from "@silverhand/shared";
import { CloseIcon } from "@/icons";
import { presentAuthor } from "../model/author-presentation";
import { t } from "@/lib/i18n";

export function quoteFromMessage(message: MessageDto): MessageQuote {
  const text = message.content.trim().replace(/\s+/gu, " ");
  let preview = text.slice(0, 160);
  if (text.length > 160) {
    preview = text.slice(0, 159).replace(/[\uD800-\uDBFF]$/u, "") + "…";
  }
  return {
    message_id: message.id,
    author: message.author ? presentAuthor(message.author).label : null,
    preview,
  };
}

export function readMessageQuote(metadata: MessageDto["metadata"]): MessageQuote | undefined {
  if (!metadata?.quote) return;
  const parsed = MessageQuoteSchema.safeParse(metadata.quote);
  if (parsed.success) return parsed.data;
}

export function MessageQuotePreview({
  quote,
  onOpen,
  onDismiss,
}: {
  quote: MessageQuote;
  onOpen?: () => void;
  onDismiss?: () => void;
}): JSX.Element {
  const author = quote.author || t("messages.quoted");
  const text = (
    <>
      <span className="block truncate font-medium text-text-primary">{author}</span>
      <span className="block truncate text-text-muted">
        {quote.preview || t("messages.attachmentMessage")}
      </span>
    </>
  );
  return (
    <div
      data-message-quote
      className="flex min-w-0 items-center gap-1 rounded-sm border-s-2 border-accent bg-(--bg-hover) text-xs"
    >
      {onOpen ? (
        <button
          type="button"
          aria-label={t("messages.goToQuotedMessage", { author })}
          className="min-w-0 flex-1 rounded-sm px-2.5 py-1.5 text-left hover:bg-bg-elevated focus-outline"
          onClick={onOpen}
        >
          {text}
        </button>
      ) : (
        <div className="min-w-0 flex-1 px-2.5 py-1.5">{text}</div>
      )}
      {onDismiss ? (
        <button
          type="button"
          aria-label={t("messages.cancelReply")}
          title={t("messages.cancelReply")}
          className="me-1 flex size-8 shrink-0 items-center justify-center rounded-md text-text-muted hover:bg-bg-elevated hover:text-text-primary focus-outline"
          onClick={onDismiss}
        >
          <CloseIcon className="size-3.5" />
        </button>
      ) : null}
    </div>
  );
}
