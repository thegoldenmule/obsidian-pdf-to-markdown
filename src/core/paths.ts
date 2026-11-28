// Pure vault-path helpers. Vault paths are "/"-separated and relative to the
// vault root; the root folder is "".

/** Normalise a user-entered folder: "/", "" and "./" all mean the vault root (""). */
export function normalizeFolder(folder: string): string {
  return folder
    .normalize("NFC")
    .replace(/\\/g, "/")
    .split("/")
    .map((segment) => segment.trim())
    .filter((segment) => segment !== "" && segment !== ".")
    .join("/");
}

/** The resources folder setting: blank means the default "Resources"; "/" means the vault root. */
export function resolveResourcesFolder(setting: string): string {
  return setting.trim() === "" ? "Resources" : normalizeFolder(setting);
}

export function joinVaultPath(folder: string, name: string): string {
  return folder === "" ? name : `${folder}/${name}`;
}

export function parentFolder(path: string): string {
  const i = path.lastIndexOf("/");
  return i === -1 ? "" : path.slice(0, i);
}

/** "a.b.PDF" → {base: "a.b", ext: "PDF"}; dotfiles and extensionless names keep ext "". */
export function splitName(name: string): { base: string; ext: string } {
  const i = name.lastIndexOf(".");
  if (i <= 0) return { base: name, ext: "" };
  return { base: name.slice(0, i), ext: name.slice(i + 1) };
}

/** Key used for collision checks: macOS/Windows file systems are case-insensitive and normalisation-insensitive. */
export function pathKey(path: string): string {
  return path.normalize("NFC").toLowerCase();
}

/** Build an `exists` predicate over a set of vault paths using {@link pathKey}. */
export function pathSet(paths: Iterable<string>): (path: string) => boolean {
  const keys = new Set<string>();
  for (const p of paths) keys.add(pathKey(p));
  return (path) => keys.has(pathKey(path));
}

/**
 * First free path among "folder/Name.ext", "folder/Name 1.ext", "folder/Name 2.ext", …
 * Pass ext "" for folders.
 */
export function uniquePath(folder: string, base: string, ext: string, exists: (path: string) => boolean): string {
  const suffix = ext === "" ? "" : `.${ext}`;
  for (let n = 0; n < 100_000; n++) {
    const candidate = joinVaultPath(folder, `${n === 0 ? base : `${base} ${n}`}${suffix}`);
    if (!exists(candidate)) return candidate;
  }
  throw new Error(`no free file name for ${joinVaultPath(folder, base + suffix)}`);
}

/**
 * Make a file base name safe for Obsidian links: characters that break wikilinks
 * or are forbidden on some platforms become "-", square brackets become parentheses.
 */
export function sanitizeFilename(base: string): string {
  const cleaned = base
    .replace(/[#^|\\:]/g, "-")
    .replace(/\[/g, "(")
    .replace(/\]/g, ")")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned === "" ? "Untitled" : cleaned;
}

/** True when `path` is `folder` itself or anything below it (segment-aware, case-insensitive). The root "" contains everything. */
export function isInFolder(path: string, folder: string): boolean {
  const f = pathKey(normalizeFolder(folder));
  if (f === "") return true;
  const p = pathKey(path);
  return p === f || p.startsWith(`${f}/`);
}

/** `excluded` is the newline-separated setting; blank lines (and "/") are ignored. */
export function isExcluded(path: string, excluded: string): boolean {
  return excluded
    .split(/\r?\n/)
    .map(normalizeFolder)
    .some((folder) => folder !== "" && isInFolder(path, folder));
}

/** Expand a leading "~" to `home`. */
export function expandHome(path: string, home: string): string {
  if (path === "~") return home;
  if (path.startsWith("~/") || path.startsWith("~\\")) return home + path.slice(1);
  return path;
}

/** Split a comma-separated setting into trimmed, non-empty items. */
export function splitList(text: string): string[] {
  return text
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
}
