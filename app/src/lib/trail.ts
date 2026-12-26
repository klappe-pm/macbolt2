/**
 * Where the window has been, for the Back and Forward buttons. The browser's own history does the moving; it does
 * not say whether there is anywhere to go, so this keeps the address of each entry by its place (`idx`) in it.
 */
export interface Trail {
  /** Address by place. A gap is an entry from before a reload: it exists, its address is not known. */
  urls: (string | undefined)[];
  index: number;
}

export const EMPTY_TRAIL: Trail = { urls: [], index: 0 };

/** The trail after a move to `url` at place `idx`. Going somewhere new (not POP) drops everything ahead of it. */
export function visit(trail: Trail, how: "PUSH" | "REPLACE" | "POP", idx: number, url: string): Trail {
  // A replace changes one entry in place, so what is ahead stays. At another place, a push came just before it.
  const isNew = how === "PUSH" || (how === "REPLACE" && idx !== trail.index);
  const urls = isNew ? trail.urls.slice(0, idx) : trail.urls.slice();
  while (urls.length < idx) urls.push(undefined);
  urls[idx] = url;
  return { urls, index: idx };
}

/**
 * How far to move for one step back (-1) or forward (1), or 0 when there is nowhere to go. Entries with the address
 * already on screen (a link to it clicked twice) are passed over, so a step always changes what is shown.
 */
export function step(trail: Trail, direction: -1 | 1): number {
  const here = trail.urls[trail.index];
  for (let i = trail.index + direction; i >= 0 && i < trail.urls.length; i += direction) {
    if (trail.urls[i] !== here) return i - trail.index;
  }
  return 0;
}
