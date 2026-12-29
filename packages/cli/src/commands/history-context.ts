import type { AgentReadHistoryDto } from '@ateam/shared';

// A history read covers one stream. Never infer a shared coordinate from the
// first message, a label, or the CLI's ambient conversation.
const coordinates = [
  'workspace_id',
  'conversation_id',
  'conversation_placement_kind',
  'conversation_roster_policy',
  'channel_id',
] as const;

/** Lossless projection for an agent reading a window. The unflagged command
 * stays a verbatim DTO, including for scripts working with absolute refs. */
export function historyContext(dto: AgentReadHistoryDto) {
  if (
    !dto.messages.length ||
    !dto.target ||
    'format' in dto ||
    'message_ref_inherits_target' in dto ||
    dto.messages.some(
      ({ message_ref: ref }) =>
        !ref ||
        coordinates.some(
          (key) =>
            !Object.hasOwn(dto.target, key) ||
            !Object.hasOwn(ref, key) ||
            ref[key] !== dto.target[key],
        ),
    )
  ) {
    return dto;
  }
  const messages = dto.messages.map((message) => {
    const ref: Partial<typeof message.message_ref> = { ...message.message_ref };
    for (const key of coordinates) delete ref[key];
    return { ...message, message_ref: ref };
  });
  const view = { format: 'history.v1', message_ref_inherits_target: coordinates, ...dto, messages };
  return Buffer.byteLength(JSON.stringify(view)) < Buffer.byteLength(JSON.stringify(dto))
    ? view
    : dto;
}
