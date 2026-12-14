import type { DirectPairCounterpart } from "@ateam/shared";

/** A draft names a participant; it does not allocate a conversation. */
export type DirectMessageTarget = Pick<DirectPairCounterpart, "kind" | "id">;
