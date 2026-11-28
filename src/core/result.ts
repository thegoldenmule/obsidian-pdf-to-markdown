// Mirrors pdf2md.py's exit codes (contract §2.3) and turns a finished process into a user-facing error.

export const EXIT = {
  OK: 0,
  INTERNAL: 1,
  USAGE: 2,
  UNREADABLE: 3,
  ENCRYPTED: 4,
  NO_TEXT: 5,
} as const;

export type ErrorKind =
  | "internal"
  | "usage"
  | "unreadable"
  | "encrypted"
  | "no_text"
  | "not_set_up"
  | "uv"
  | "timeout"
  | "killed"
  | "aborted"
  | "spawn"
  | "output";

export interface ExitFailure {
  kind: ErrorKind;
  code: number | null;
  userMessage: string;
}

export interface ExitInfo {
  code: number | null;
  signal: string | null;
  timedOut: boolean;
  aborted?: boolean;
  stderr: string;
  timeoutSeconds: number;
  ocrEnabled?: boolean;
}

const ERROR_LINE = /^pdf2md: error: (.*)$/;

/** Message of the last `pdf2md: error: …` line, or null if the script never printed one. */
export function lastPdf2mdError(stderr: string): string | null {
  const lines = stderr.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = ERROR_LINE.exec(lines[i]!.trimEnd());
    if (m) return m[1]!.trim();
  }
  return null;
}

export const SETUP_HINT = "Open Settings → PDF to Markdown → Check setup.";

/** What an offline `uv run` could not find in uv's cache. */
export type MissingDependency = "python" | "script" | "with";

/**
 * Recognises uv refusing to download in offline mode (same text from uv 0.11.18 and 0.12.9 with an empty UV_CACHE_DIR):
 *
 *     × No solution found when resolving script dependencies:      (or: resolving `--with` dependencies:)
 *     ╰─▶ Because pymupdf was not found in the cache and you require pymupdf>=2.2,<3, …
 *     hint: Packages were unavailable because the network was disabled. When the network is disabled,
 *     registry packages may only be read from the cache.
 *
 * and, with no usable Python, "hint: A managed Python download is available for Python >=3.11, but uv is set
 * to offline mode" (or "… but Python downloads are set to 'never'").
 */
export function missingDependency(stderr: string): MissingDependency | null {
  if (/managed Python download is available[\s\S]*?but (?:uv is set to offline mode|Python downloads are set to 'never')/.test(stderr)) {
    return "python";
  }
  const offline =
    /Packages were unavailable because the network was disabled/.test(stderr) ||
    /Network connectivity is disabled, but the requested data wasn't found in the cache/.test(stderr);
  if (!offline) return null;
  return /resolving `--with` dependencies/.test(stderr) ? "with" : "script";
}

function notSetUpMessage(missing: MissingDependency, stderr: string, ocrEnabled: boolean): string {
  switch (missing) {
    case "python":
      return `uv has no Python 3.11 or later to run the converter yet. ${SETUP_HINT}`;
    case "script":
      return `Dependencies aren't installed yet. ${SETUP_HINT}`;
    case "with": {
      const what = /rapidocr[-_]onnxruntime/i.test(stderr)
        ? "OCR packages aren't"
        : ocrEnabled
          ? "OCR or extra packages aren't"
          : "Extra packages aren't";
      return `${what} installed yet. ${SETUP_HINT}`;
    }
  }
}

function lastLine(stderr: string): string | null {
  const lines = stderr.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "");
  return lines.length > 0 ? lines[lines.length - 1]! : null;
}

/** null means success. */
export function interpretExit(info: ExitInfo): ExitFailure | null {
  const { code, signal, stderr } = info;
  if (info.aborted) return { kind: "aborted", code, userMessage: "conversion cancelled" };
  if (info.timedOut) return { kind: "timeout", code, userMessage: `timed out after ${info.timeoutSeconds} s` };
  if (code === EXIT.OK) return null;
  if (code === null) {
    return { kind: "killed", code, userMessage: `converter was killed${signal ? ` (${signal})` : ""}` };
  }

  const message = lastPdf2mdError(stderr);
  if (message === null) {
    // uv's own exit codes overlap 1/2, so no error line means uv itself failed.
    const missing = missingDependency(stderr);
    if (missing) return { kind: "not_set_up", code, userMessage: notSetUpMessage(missing, stderr, info.ocrEnabled ?? false) };
    const detail = lastLine(stderr) ?? `exit code ${code}`;
    return { kind: "uv", code, userMessage: `uv failed to run the converter: ${detail}` };
  }

  switch (code) {
    case EXIT.INTERNAL:
      return { kind: "internal", code, userMessage: `converter crashed: ${message}` };
    case EXIT.USAGE:
      return { kind: "usage", code, userMessage: `internal: bad arguments (${message})` };
    case EXIT.UNREADABLE:
      return { kind: "unreadable", code, userMessage: `could not read PDF: ${message}` };
    case EXIT.ENCRYPTED:
      return { kind: "encrypted", code, userMessage: "PDF is password-protected" };
    case EXIT.NO_TEXT:
      return {
        kind: "no_text",
        code,
        userMessage: info.ocrEnabled
          ? "no text found, even with OCR"
          : "no text layer, likely scanned; enable OCR in settings",
      };
    default:
      return { kind: "internal", code, userMessage: `converter failed (exit ${code}): ${message}` };
  }
}
