// Waiting helpers: for a file that is still being copied into the vault to stop growing, and polling for a condition.

export interface FileStat {
  size: number;
  mtime: number;
}

export interface StableOptions {
  intervalMs?: number;
  stableReads?: number;
  maxMs?: number;
  now?: () => number;
}

export interface StableResult {
  /** false when maxMs elapsed before the size settled; callers proceed anyway. */
  stable: boolean;
  size: number;
}

/**
 * Resolves once `stableReads` consecutive stats report the same non-zero size and mtime.
 * Rejects if the file disappears.
 */
export async function waitForStableSize(
  stat: () => Promise<FileStat | null>,
  sleep: (ms: number) => Promise<void>,
  { intervalMs = 1000, stableReads = 2, maxMs = 120_000, now = Date.now }: StableOptions = {},
): Promise<StableResult> {
  const start = now();
  let prev: FileStat | null = null;
  let matching = 0;
  for (;;) {
    const s = await stat();
    if (!s) throw new Error("file disappeared");
    matching = prev && prev.size === s.size && prev.mtime === s.mtime ? matching + 1 : 1;
    prev = s;
    if (s.size > 0 && matching >= stableReads) return { stable: true, size: s.size };
    if (now() - start >= maxMs) return { stable: false, size: s.size };
    await sleep(intervalMs);
  }
}

export interface PollOptions {
  intervalMs?: number;
  maxMs?: number;
  now?: () => number;
  /** Checked before each attempt; polling stops (returning null) once it returns true. */
  cancelled?: () => boolean;
}

/** Calls `check` until it returns a non-null value or `maxMs` elapses (null). It runs at least once. */
export async function pollFor<T>(
  check: () => T | null,
  sleep: (ms: number) => Promise<void>,
  { intervalMs = 500, maxMs = 5000, now = Date.now, cancelled = () => false }: PollOptions = {},
): Promise<T | null> {
  const start = now();
  for (;;) {
    if (cancelled()) return null;
    const value = check();
    if (value !== null) return value;
    if (now() - start >= maxMs) return null;
    await sleep(intervalMs);
  }
}
