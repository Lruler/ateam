import { readMessageAnswerMetadata, readMessageAnswerWithdrawnMetadata } from "@ateam/shared";
import { EventPerson } from "@/features/tasks/components/task-event-person";
import { t, tRich } from "@/lib/i18n";
import "../message-answers.css";
import { GenericNarrationFallback, type RendererProps } from "./shared";

/** Keep the full reply readable and the entire row a link to the question. */
export function MessageAnswerRow(props: RendererProps): JSX.Element {
  const meta = readMessageAnswerMetadata(
    (props.message.metadata ?? null) as Record<string, unknown> | null,
  );
  if (!meta) {
    return <GenericNarrationFallback {...props} />;
  }

  const picks = meta.options.map((option) => option.label);
  if (meta.other !== null) {
    picks.push(t("messages.optionOtherAnswer", { text: meta.other }));
  }
  const answerer = <EventPerson person={meta.answerer} />;
  const author = <EventPerson person={meta.question_author} />;

  return (
    <button
      type="button"
      data-task-event-line
      data-message-answer-line
      onClick={() => props.onLocateMessage?.(meta.answer_to)}
      className="w-full min-w-0 justify-start gap-1 text-left text-text-muted"
    >
      <span data-task-event-meta className="min-w-0">
        {meta.changed
          ? tRich("messages.answerEvent.changed", { answerer })
          : tRich("messages.answerEvent.answered", { answerer, author })}
      </span>
      <span data-answer-body className="text-text-secondary">
        {picks.join("\n")}
      </span>
    </button>
  );
}

/** "shiki withdrew the answer to Norman's question" — same line form. */
export function MessageAnswerWithdrawnRow(props: RendererProps): JSX.Element {
  const meta = readMessageAnswerWithdrawnMetadata(
    (props.message.metadata ?? null) as Record<string, unknown> | null,
  );
  if (!meta) {
    return <GenericNarrationFallback {...props} />;
  }

  return (
    <button
      type="button"
      data-task-event-line
      data-message-answer-line
      onClick={() => props.onLocateMessage?.(meta.answer_to)}
      className="w-full min-w-0 justify-start text-left text-text-muted"
    >
      <span data-task-event-meta className="min-w-0">
        {tRich("messages.answerEvent.withdrawn", {
          answerer: <EventPerson person={meta.answerer} />,
          author: <EventPerson person={meta.question_author} />,
        })}
      </span>
    </button>
  );
}
