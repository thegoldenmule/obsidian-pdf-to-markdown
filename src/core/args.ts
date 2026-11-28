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

function uvRunPrefix({ ocr, extraWith }: UvWithOptions, scriptPath: string): string[] {
  const withs = [...(ocr ? [OCR_PACKAGE] : []), ...extraWith];
  return ["run", "--quiet", "--no-progress", ...withs.flatMap((w) => ["--with", w]), "--script", scriptPath];
}

export function buildUvArgs(o: ConvertArgsOptions): string[] {
  const args = [
    ...uvRunPrefix(o, o.scriptPath),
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

export function buildVersionArgs(o: UvWithOptions & { scriptPath: string }): string[] {
  return [...uvRunPrefix(o, o.scriptPath), "--version"];
}

/** GUI apps on macOS get a minimal PATH, so put uv's own directory and Homebrew first. */
export function buildConverterEnv(
  base: Record<string, string | undefined>,
  uvDir: string,
  delimiter: string,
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
  };
}
