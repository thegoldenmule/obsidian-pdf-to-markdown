import assert from "node:assert/strict";
import { test } from "node:test";
import { detectUv, resolveUv, uvCandidates } from "../src/uv.ts";

test("uvCandidates order on macOS/Linux", () => {
  assert.deepEqual(uvCandidates("/Users/me", "darwin"), [
    "/opt/homebrew/bin/uv",
    "/Users/me/.local/bin/uv",
    "/usr/local/bin/uv",
    "/Users/me/.cargo/bin/uv",
    "/usr/bin/uv",
  ]);
});

test("uvCandidates on Windows use USERPROFILE", () => {
  assert.deepEqual(uvCandidates("C:\\Users\\home", "win32", { USERPROFILE: "C:\\Users\\me" }), [
    "C:\\Users\\me\\.local\\bin\\uv.exe",
    "C:\\Users\\me\\.cargo\\bin\\uv.exe",
  ]);
});

test("detectUv returns the first existing candidate", async () => {
  const present = new Set(["/Users/me/.cargo/bin/uv", "/Users/me/.local/bin/uv"]);
  const found = await detectUv({ home: "/Users/me", platform: "darwin", exists: async (p) => present.has(p) });
  assert.equal(found, "/Users/me/.local/bin/uv");
});

test("detectUv falls back to the login shell", async () => {
  const deps = {
    home: "/Users/me",
    platform: "darwin",
    exists: async (p: string) => p === "/nix/store/x/bin/uv",
    execShell: async () => "some motd\n/nix/store/x/bin/uv\n",
  };
  assert.equal(await detectUv(deps), "/nix/store/x/bin/uv");
  assert.equal(await detectUv({ ...deps, execShell: async () => "uv: not found" }), null);
  assert.equal(await detectUv({ ...deps, execShell: async () => Promise.reject(new Error("timeout")) }), null);
});

test("resolveUv prefers the setting, then detection", async () => {
  assert.equal(await resolveUv(" /custom/uv ", async () => "/detected/uv"), "/custom/uv");
  assert.equal(await resolveUv("", async () => "/detected/uv"), "/detected/uv");
  await assert.rejects(resolveUv("", async () => null), /uv not found/);
  assert.match(await resolveUv("~/bin/uv", async () => null), /^\/.+\/bin\/uv$/);
});
