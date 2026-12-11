import {
  type MessageDto,
  readTaskSystemMetadata,
  readTaskSystemMetadataPartial,
} from "@silverhand/shared";

export interface TaskEventFold {
  /** Stable React key: the run's first event. */
  key: string;
  /** Oldest first; the last one is what the folded line shows. */
  events: MessageDto[];
}

/** Splits an activity run into folds of consecutive events on the same task. An
 *  event that names no task stands alone. */
export function foldTaskRuns(messages: readonly MessageDto[]): TaskEventFold[] {
  const folds: TaskEventFold[] = [];
  let lastTask: number | null = null;

  for (const message of messages) {
    const task = readTaskSystemMetadataPartial(message.metadata)?.task_number ?? null;
    const current = folds[folds.length - 1];
    if (current && task !== null && task === lastTask) {
      current.events.push(message);
    } else {
      folds.push({ key: message.id, events: [message] });
    }
    lastTask = task;
  }

  return folds;
}

/** Several tasks created together by one person can share one line. Mixed authors,
 * cross-conversation notices and legacy events keep their individual wording. */
export function createdTogether(messages: readonly MessageDto[]) {
  if (messages.length < 3) return null;
  const group = [];
  for (const message of messages) {
    const meta = readTaskSystemMetadata(message.metadata);
    if (!meta || meta.subtype !== "task_create" || !meta.actor.id || meta.cross_conversation)
      return null;
    const first = group[0]?.meta;
    if (first && (first.actor.kind !== meta.actor.kind || first.actor.id !== meta.actor.id))
      return null;
    group.push({ id: message.id, meta });
  }
  return group;
}
