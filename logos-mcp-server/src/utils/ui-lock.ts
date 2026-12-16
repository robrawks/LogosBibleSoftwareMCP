/**
 * ui-lock.ts
 *
 * Serialises every operation that drives the Logos UI (`open logos4:`
 * dispatches and the history check that follows them). MCP clients may
 * invoke tools concurrently; two opens interleaving could be mistaken for
 * each other. Not re-entrant: composite operations must take the lock once
 * and call the unlocked internals.
 */

let tail: Promise<void> = Promise.resolve();

export async function withUiLock<T>(fn: () => Promise<T>): Promise<T> {
  let release!: () => void;
  const mine = new Promise<void>((r) => (release = r));
  const previous = tail;
  tail = previous.then(() => mine);
  await previous;
  try {
    return await fn();
  } finally {
    release();
  }
}
