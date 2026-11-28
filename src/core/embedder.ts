// Pure helpers for finding the note a PDF was embedded in ("the embedder"), so its
// converted note can be created next to it. The Obsidian lookups live in pipeline.ts.

/** A note open in an editor, with its current (possibly unsaved) text. */
export interface OpenNote {
  path: string;
  text: string;
}

/** A note that links to the PDF according to the metadata cache. */
export interface Backlink {
  path: string;
  /** Modification time; the most recently edited backlink wins. */
  mtime: number;
}

/** Resolves a link path from `sourcePath` to a vault path, or null when it points nowhere. */
export type ResolveLink = (linkpath: string, sourcePath: string) => string | null;

const FENCED_CODE = /^(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^\1[ \t]*$|(?![\s\S]))/gm;
const INLINE_CODE = /`[^`\n]*`/g;
const WIKILINK = /\[\[([^\]\n]+?)\]\]/g;
// [text](dest) or [text](<dest>), with an optional "title". One level of parentheses is allowed in a bare dest.
const MDLINK = /\[[^\]\n]*\]\(\s*(<[^>\n]*>|[^()\s]*(?:\([^()\s]*\)[^()\s]*)*)(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/g;
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** Drop "#heading", "#^block" or "#page=2" from a link target. */
function stripSubpath(target: string): string {
  const i = target.indexOf("#");
  return (i === -1 ? target : target.slice(0, i)).trim();
}

function decode(target: string): string {
  try {
    return decodeURIComponent(target);
  } catch {
    return target;
  }
}

/**
 * Link paths of every wikilink, Markdown link and embed in `text`, without aliases or subpaths,
 * in order of appearance and without duplicates. Code blocks and inline code are ignored, and so are URLs.
 */
export function linkTargets(text: string): string[] {
  const prose = text.replace(FENCED_CODE, "").replace(INLINE_CODE, "");
  const found = new Set<string>();
  const add = (target: string) => {
    if (target !== "") found.add(target);
  };
  for (const m of prose.matchAll(WIKILINK)) {
    // "x.pdf|alias"; inside tables the pipe is escaped as "\|".
    const inner = m[1]!.split("|")[0]!.replace(/\\$/, "");
    add(stripSubpath(inner));
  }
  for (const m of prose.matchAll(MDLINK)) {
    let dest = m[1]!;
    if (dest.startsWith("<")) dest = dest.slice(1, -1);
    if (URL_SCHEME.test(dest)) continue;
    add(stripSubpath(decode(dest)));
  }
  return [...found];
}

/** True when some link in `note` resolves to `pdfPath`. */
export function linksTo(note: OpenNote, pdfPath: string, resolve: ResolveLink): boolean {
  return linkTargets(note.text).some((linkpath) => resolve(linkpath, note.path) === pdfPath);
}

export interface ChooseEmbedderInput {
  pdfPath: string;
  /** Notes open in editors, active note first. */
  openNotes: OpenNote[];
  /** Notes the metadata cache says link to the PDF. */
  backlinks: Backlink[];
  resolve: ResolveLink;
  /** Notes never chosen, such as the PDF's own converted notes. */
  ignore?: (notePath: string) => boolean;
}

/**
 * The note the PDF is most likely embedded in: the first open note (active first) whose editor text
 * links to it, else the most recently modified cached backlink. Null when there is none.
 */
export function chooseEmbedder({ pdfPath, openNotes, backlinks, resolve, ignore = () => false }: ChooseEmbedderInput): string | null {
  const eligible = (path: string) => path !== pdfPath && !ignore(path);
  for (const note of openNotes) {
    if (eligible(note.path) && linksTo(note, pdfPath, resolve)) return note.path;
  }
  const sorted = backlinks
    .filter((b) => eligible(b.path))
    .sort((a, b) => b.mtime - a.mtime || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return sorted[0]?.path ?? null;
}
