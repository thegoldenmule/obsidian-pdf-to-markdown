// argv and environment for invoking pdf2md.py through uv (contract §2.1).

export const OCR_PACKAGE = "rapidocr_onnxruntime";

export interface UvWithOptions {
  ocr: boolean;
  extraWith: string[];
}

export interface ConvertArgsOptions extends UvWithOptions {
  scriptPath: string;
  pdfAbsPath: string;
  outPath: string;
  metaPath: string;
  imagesDirAbs?: string;
  imageLinkPrefix?: string;
}

/**
 * Conversions must never download anything (Obsidian's developer policy: plugins must not install their
 * dependencies). `--offline` stops uv fetching packages and, as uv confirms ("a managed Python download
 * is available …, but uv is set to offline mode" in uv 0.11 and 0.12), managed Python builds too; `--no-python-downloads` says
 * the latter explicitly in case a future uv separates them. Only Check setup runs without these flags.
 */
export const OFFLINE_FLAGS = ["--offline", "--no-python-downloads"] as const;

function uvRunPrefix({ ocr, extraWith }: UvWithOptions, scriptPath: string, offline: boolean): string[] {
  const withs = [...(ocr ? [OCR_PACKAGE] : []), ...extraWith];
  return [
    "run",
    "--quiet",
    "--no-progress",
    ...(offline ? OFFLINE_FLAGS : []),
    ...withs.flatMap((w) => ["--with", w]),
    "--script",
    scriptPath,
  ];
}

/** argv for one conversion. Always offline: it only uses what Check setup put in uv's cache. */
export function buildUvArgs(o: ConvertArgsOptions): string[] {
  const args = [
    ...uvRunPrefix(o, o.scriptPath, true),
    o.pdfAbsPath,
    "-o",
    o.outPath,
    "--meta-out",
    o.metaPath,
    "--no-frontmatter",
  ];
  if (o.imagesDirAbs) {
    args.push(
      "--images-dir",
      o.imagesDirAbs,
      "--image-link-prefix",
      o.imageLinkPrefix ?? "",
      "--image-link-style",
      "wikilink",
    );
  }
  return args;
}

/**
 * argv for `pdf2md.py --version` with the same `--with` packages as a conversion, but online: this is what
 * Check setup runs, and the only command that lets uv download PyMuPDF, OCR, extra packages or Python.
 */
export function buildVersionArgs(o: UvWithOptions & { scriptPath: string }): string[] {
  return [...uvRunPrefix(o, o.scriptPath, false), "--version"];
}

/**
 * GUI apps on macOS get a minimal PATH, so put uv's own directory and Homebrew first.
 * offline: also set UV_OFFLINE and UV_PYTHON_DOWNLOADS, a backstop for the argv flags.
 */
export function buildConverterEnv(
  base: Record<string, string | undefined>,
  uvDir: string,
  delimiter: string,
  offline: boolean,
): Record<string, string | undefined> {
  const path = [uvDir, "/opt/homebrew/bin", "/usr/local/bin", base.PATH]
    .filter((p): p is string => typeof p === "string" && p !== "")
    .join(delimiter);
  return {
    ...base,
    PATH: path,
    PYMUPDF_MESSAGE: "fd:2",
    PYTHONUTF8: "1",
    PYTHONIOENCODING: "utf-8",
    NO_COLOR: "1",
    ...(offline ? { UV_OFFLINE: "1", UV_PYTHON_DOWNLOADS: "never" } : {}),
  };
}
