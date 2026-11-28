// Locating uv and checking that the converter environment works. No obsidian import.
import { execFile } from "node:child_process";
import { access, constants } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildVersionArgs } from "./core/args.ts";
import { expandHome } from "./core/paths.ts";
import { lastPdf2mdError } from "./core/result.ts";
import { converterEnv, runProcess } from "./converter.ts";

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
  exists: (file: string) => Promise<boolean>;
  /** Asks the user's login shell for `command -v uv`; returns its stdout. */
  execShell?: () => Promise<string>;
}

export async function detectUv(deps: DetectDeps): Promise<string | null> {
  for (const candidate of uvCandidates(deps.home, deps.platform, deps.env)) {
    if (await deps.exists(candidate)) return candidate;
  }
  if (deps.execShell && deps.platform !== "win32") {
    try {
      const found = (await deps.execShell()).trim().split(/\r?\n/).pop()?.trim() ?? "";
      if (found.startsWith("/") && (await deps.exists(found))) return found;
    } catch {
      // No login shell or uv not on its PATH either.
    }
  }
  return null;
}

async function isExecutable(file: string): Promise<boolean> {
  try {
    await access(file, process.platform === "win32" ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function loginShellLookup(): Promise<string> {
  const shell = process.env.SHELL || "/bin/sh";
  return new Promise((resolve, reject) => {
    execFile(shell, ["-lc", "command -v uv"], { timeout: 5000, encoding: "utf8" }, (error, stdout) => {
      if (error) reject(new Error(error.message));
      else resolve(stdout);
    });
  });
}

export function detectUvOnThisMachine(): Promise<string | null> {
  return detectUv({
    home: os.homedir(),
    platform: process.platform,
    env: process.env,
    exists: isExecutable,
    execShell: loginShellLookup,
  });
}

/** The configured uv path (with ~ expanded), else the detected one. */
export async function resolveUv(setting: string, detect: () => Promise<string | null>): Promise<string> {
  const configured = setting.trim();
  if (configured !== "") return expandHome(configured, os.homedir());
  const detected = await detect();
  if (!detected) throw new Error("uv not found — set path in settings");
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
    cwd: os.tmpdir(),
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
