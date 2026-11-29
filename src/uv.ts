// Locating uv and checking that the converter environment works. No obsidian import, no file-system access.
import os from "node:os";
import path from "node:path";
import { buildVersionArgs } from "./core/args.ts";
import { expandHome } from "./core/paths.ts";
import { lastPdf2mdError } from "./core/result.ts";
import { converterEnv, runProcess, uvWorkingDir } from "./converter.ts";

/** How long `uv --version` may take before a candidate counts as not working. */
const PROBE_TIMEOUT_MS = 3000;

export const UV_NOT_FOUND =
  "uv not found in the usual install folders. If uv is installed somewhere else, enter its full path under Settings → PDF to Markdown → uv path.";

/** Well-known uv install locations, most likely first. */
export function uvCandidates(home: string, platform: string, env: Record<string, string | undefined> = {}): string[] {
  if (platform === "win32") {
    const profile = env.USERPROFILE || home;
    return [path.win32.join(profile, ".local", "bin", "uv.exe"), path.win32.join(profile, ".cargo", "bin", "uv.exe")];
  }
  const p = path.posix;
  return [
    "/opt/homebrew/bin/uv",
    p.join(home, ".local/bin/uv"),
    "/usr/local/bin/uv",
    p.join(home, ".cargo/bin/uv"),
    "/usr/bin/uv",
  ];
}

export interface DetectDeps {
  home: string;
  platform: string;
  env?: Record<string, string | undefined>;
  /** Whether `file` runs as uv (in the plugin: `file --version` exits 0). */
  works: (file: string) => Promise<boolean>;
}

/** The first candidate that runs. There is no shell or PATH lookup: elsewhere, the user sets uv path. */
export async function detectUv(deps: DetectDeps): Promise<string | null> {
  for (const candidate of uvCandidates(deps.home, deps.platform, deps.env)) {
    if (await deps.works(candidate)) return candidate;
  }
  return null;
}

/**
 * Runs `file --version` (execFile, no shell) with a short timeout. The answer comes within the timeout (plus a
 * grace second) even when the process can't be killed promptly, for example while the OS is still vetting the
 * binary before it runs: then the candidate counts as not working and is killed in the background.
 */
export async function runsAsUv(file: string): Promise<boolean> {
  const deadline = AbortSignal.timeout(PROBE_TIMEOUT_MS + 1000);
  const expired = new Promise<null>((resolve) => deadline.addEventListener("abort", () => resolve(null), { once: true }));
  const probe = runProcess(file, ["--version"], { cwd: uvWorkingDir(), timeoutMs: PROBE_TIMEOUT_MS, signal: deadline });
  const r = await Promise.race([probe, expired]);
  return r !== null && r.spawnError === null && r.code === 0 && !r.timedOut && !r.aborted;
}

export function detectUvOnThisMachine(): Promise<string | null> {
  return detectUv({ home: os.homedir(), platform: process.platform, env: process.env, works: runsAsUv });
}

/** The configured uv path (with ~ expanded), else the detected one. */
export async function resolveUv(setting: string, detect: () => Promise<string | null>): Promise<string> {
  const configured = setting.trim();
  if (configured !== "") return expandHome(configured, os.homedir());
  const detected = await detect();
  if (!detected) throw new Error(UV_NOT_FOUND);
  return detected;
}

export interface CheckSetupOptions {
  uvPath: string;
  scriptPath: string;
  ocr: boolean;
  extraWith: string[];
  timeoutMs: number;
}

/**
 * Runs `pdf2md.py --version` through uv with network access, so uv downloads PyMuPDF, the OCR and extra
 * packages and, if needed, Python into its cache. The only place the plugin lets uv download anything; it runs
 * only when the user clicks Check setup. Resolves with the version line.
 */
export async function checkSetup(o: CheckSetupOptions): Promise<string> {
  const r = await runProcess(o.uvPath, buildVersionArgs(o), {
    cwd: uvWorkingDir(),
    env: converterEnv(o.uvPath, false),
    timeoutMs: o.timeoutMs,
  });
  if (r.spawnError) throw new Error(r.spawnError);
  if (r.timedOut) throw new Error(`timed out after ${Math.round(o.timeoutMs / 1000)} s`);
  if (r.code !== 0) {
    const detail =
      lastPdf2mdError(r.stderr) ?? r.stderr.trim().split(/\r?\n/).pop() ?? `exit code ${r.code ?? r.signal}`;
    throw new Error(detail || `exit code ${r.code ?? r.signal}`);
  }
  return r.stdout.trim();
}
