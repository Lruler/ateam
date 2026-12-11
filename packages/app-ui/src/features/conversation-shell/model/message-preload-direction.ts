export type MessagePreloadDirection = "older" | "newer";

/** A bounded window must not replace the page it just fetched by loading its
 * other edge. Keep the selected direction across data/layout changes; only
 * reader input or an explicit navigation command changes it. */
export function messagePreloadEdge(
  nearTop: boolean,
  nearBottom: boolean,
  direction: MessagePreloadDirection | null,
): MessagePreloadDirection | null {
  if (direction === "older") return nearTop ? "older" : null;
  if (direction === "newer") return nearBottom ? "newer" : null;
  return nearTop ? "older" : nearBottom ? "newer" : null;
}
