import assert from "node:assert/strict";
import { test } from "node:test";
import { type FileStat, pollFor, waitForStableSize } from "../src/core/stable.ts";

function fakes(stats: (FileStat | null)[]) {
  let clock = 0;
  let i = 0;
  const sleeps: number[] = [];
  return {
    stat: async () => stats[Math.min(i++, stats.length - 1)] ?? null,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      clock += ms;
    },
    now: () => clock,
    sleeps,
    reads: () => i,
  };
}

test("resolves after two equal non-zero reads", async () => {
  const f = fakes([
    { size: 0, mtime: 1 },
    { size: 10, mtime: 2 },
    { size: 20, mtime: 3 },
    { size: 20, mtime: 3 },
  ]);
  const r = await waitForStableSize(f.stat, f.sleep, { now: f.now });
  assert.deepEqual(r, { stable: true, size: 20 });
  assert.equal(f.reads(), 4);
  assert.deepEqual(f.sleeps, [1000, 1000, 1000]);
});

test("zero-size files are never considered stable", async () => {
  const f = fakes([{ size: 0, mtime: 1 }]);
  const r = await waitForStableSize(f.stat, f.sleep, { now: f.now, maxMs: 5000 });
  assert.deepEqual(r, { stable: false, size: 0 });
});

test("an mtime change resets the count", async () => {
  const f = fakes([
    { size: 5, mtime: 1 },
    { size: 5, mtime: 2 },
    { size: 5, mtime: 2 },
  ]);
  assert.deepEqual(await waitForStableSize(f.stat, f.sleep, { now: f.now }), { stable: true, size: 5 });
  assert.equal(f.reads(), 3);
});

test("gives up after maxMs with a warning result", async () => {
  let n = 0;
  let clock = 0;
  const r = await waitForStableSize(
    async () => ({ size: ++n, mtime: n }),
    async (ms) => {
      clock += ms;
    },
    { now: () => clock, maxMs: 3000 },
  );
  assert.equal(r.stable, false);
  assert.equal(clock, 3000);
});

test("rejects when the file disappears", async () => {
  const f = fakes([{ size: 5, mtime: 1 }, null]);
  await assert.rejects(waitForStableSize(f.stat, f.sleep, { now: f.now }), /disappeared/);
});

test("pollFor returns the first non-null value", async () => {
  const f = fakes([]);
  let calls = 0;
  const value = await pollFor(() => (++calls === 3 ? "found" : null), f.sleep, { intervalMs: 500, maxMs: 5000, now: f.now });
  assert.equal(value, "found");
  assert.equal(calls, 3);
  assert.deepEqual(f.sleeps, [500, 500]);
});

test("pollFor gives up after maxMs and checks at least once", async () => {
  const f = fakes([]);
  let calls = 0;
  assert.equal(await pollFor(() => (calls++, null), f.sleep, { intervalMs: 500, maxMs: 5000, now: f.now }), null);
  assert.equal(calls, 11);
  calls = 0;
  assert.equal(await pollFor(() => (calls++, null), f.sleep, { maxMs: 0, now: f.now }), null);
  assert.equal(calls, 1);
});

test("pollFor stops when cancelled", async () => {
  const f = fakes([]);
  let calls = 0;
  const value = await pollFor(() => (++calls, null), f.sleep, { now: f.now, cancelled: () => calls >= 2 });
  assert.equal(value, null);
  assert.equal(calls, 2);
});
