// Runs pdf2md.py through uv, offline. No obsidian import and no file-system access of its own, so it is
// node-testable: the temp files go through an injected TempFiles (the vault adapter in the plugin, node fs in tests).
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildConverterEnv, buildUvArgs } from "./core/args.ts";
import { interpretExit, type ErrorKind } from "./core/result.ts";

const MAX_BUFFER = 16 * 1024 * 1024;

/** pdf2md.py --meta-out JSON (schema 1). Every field is optional from the plugin's point of view. */
export interface Pdf2mdMeta {
  schema?: number;
  ok?: boolean;
  pdf2md_version?: string;
  page_count?: number;
  pages_converted?: number;
  title?: string | null;
  author?: string | null;
  chars?: number;
  ocr_used?: boolean;
  images?: string[];
  warnings?: string[];
}

/** A folder for one conversion's out.md and meta.json. */
export interface TempDir {
  /** Absolute path of a file in the folder, for the script's argv. */
  absPath(name: string): string;
  /** Text of a file in the folder; rejects when the file is missing. */
  read(name: string): Promise<string>;
  /** Deletes the folder and everything in it. Never rejects. */
  remove(): Promise<void>;
}

/** Creates the per-run temp folders. */
export interface TempFiles {
  /** Creates a new, empty folder. */
  create(): Promise<TempDir>;
}

export interface ConverterOptions {
  uvPath: string;
  scriptPath: string;
  pdfAbsPath: string;
  imagesDirAbs?: string;
  imageLinkPrefix?: string;
  ocr: boolean;
  extraWith: string[];
  timeoutMs: number;
  signal?: AbortSignal;
  temp: TempFiles;
}

export interface ConverterResult {
  markdown: string;
  meta: Pdf2mdMeta | null;
  stderr: string;
}

export class ConversionError extends Error {
  readonly kind: ErrorKind;
  readonly code: number | null;
  readonly userMessage: string;
  readonly stderr: string;

  constructor(kind: ErrorKind, code: number | null, userMessage: string, stderr: string) {
    super(userMessage);
    this.name = "ConversionError";
    this.kind = kind;
    this.code = code;
    this.userMessage = userMessage;
    this.stderr = stderr;
  }
}

export interface ProcessResult {
  code: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  /** Set when the process could not be started or its output overflowed. */
  spawnError: string | null;
}

export interface ProcessOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  timeoutMs: number;
  signal?: AbortSignal;
}

/** execFile (argv array, never a shell) that always resolves with whatever happened. */
export function runProcess(file: string, args: string[], o: ProcessOptions): Promise<ProcessResult> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      {
        cwd: o.cwd,
        env: o.env,
        timeout: o.timeoutMs,
        maxBuffer: MAX_BUFFER,
        killSignal: "SIGTERM",
        signal: o.signal,
        windowsHide: true,
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        const aborted = o.signal?.aborted ?? false;
        if (!error) {
          resolve({ code: 0, signal: null, stdout, stderr, timedOut: false, aborted, spawnError: null });
          return;
        }
        const e = error as NodeJS.ErrnoException & { code?: number | string | null; killed?: boolean; signal?: string | null };
        let spawnError: string | null = null;
        if (typeof e.code === "string" && !aborted) {
          spawnError =
            e.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
              ? "converter output exceeded 16 MB"
              : `could not start ${file} (${e.code})`;
        }
        resolve({
          code: typeof e.code === "number" ? e.code : null,
          signal: e.signal ?? null,
          stdout: stdout ?? "",
          stderr: stderr ?? "",
          timedOut: Boolean(e.killed) && !aborted && spawnError === null,
          aborted,
          spawnError,
        });
      },
    );
  });
}

/** offline: true for conversions (never download), false only for Check setup. */
export function converterEnv(uvPath: string, offline: boolean): Record<string, string | undefined> {
  return buildConverterEnv(process.env, path.dirname(uvPath), path.delimiter, offline);
}

/**
 * The working directory for uv. The same for conversions and Check setup, so uv discovers the same
 * configuration (uv.toml in the working directory's parents) for both, and none from the vault.
 */
export function uvWorkingDir(): string {
  return tmpdir();
}

export async function runConverter(o: ConverterOptions): Promise<ConverterResult> {
  const dir = await o.temp.create();
  try {
    const args = buildUvArgs({
      scriptPath: o.scriptPath,
      pdfAbsPath: o.pdfAbsPath,
      outPath: dir.absPath("out.md"),
      metaPath: dir.absPath("meta.json"),
      ocr: o.ocr,
      extraWith: o.extraWith,
      imagesDirAbs: o.imagesDirAbs,
      imageLinkPrefix: o.imageLinkPrefix,
    });
    const r = await runProcess(o.uvPath, args, {
      cwd: uvWorkingDir(),
      env: converterEnv(o.uvPath, true),
      timeoutMs: o.timeoutMs,
      signal: o.signal,
    });
    if (r.spawnError) throw new ConversionError("spawn", null, r.spawnError, r.stderr);

    const failure = interpretExit({
      code: r.code,
      signal: r.signal,
      timedOut: r.timedOut,
      aborted: r.aborted,
      stderr: r.stderr,
      timeoutSeconds: Math.round(o.timeoutMs / 1000),
      ocrEnabled: o.ocr,
    });
    if (failure) throw new ConversionError(failure.kind, failure.code, failure.userMessage, r.stderr);

    let markdown: string;
    try {
      markdown = await dir.read("out.md");
    } catch {
      throw new ConversionError("output", r.code, "converter exited successfully but wrote no output", r.stderr);
    }
    return { markdown, meta: await readMeta(dir), stderr: r.stderr };
  } finally {
    await dir.remove();
  }
}

async function readMeta(dir: TempDir): Promise<Pdf2mdMeta | null> {
  try {
    const parsed: unknown = JSON.parse(await dir.read("meta.json"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}
