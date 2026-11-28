// Builds the Markdown note written next to a converted PDF (contract §2.6).

/** YAML double-quoted scalar. */
export function yamlQuote(value: string): string {
  const escaped = value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t");
  return `"${escaped}"`;
}

/** Local date as YYYY-MM-DD. */
export function formatDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export interface FrontmatterInput {
  pdfPath: string;
  pages?: number | null;
  date: string;
  tags: string[];
}

export function buildFrontmatter({ pdfPath, pages, date, tags }: FrontmatterInput): string {
  const lines = ["---", `source: ${yamlQuote(`[[${pdfPath}]]`)}`];
  if (typeof pages === "number" && Number.isFinite(pages)) lines.push(`pages: ${pages}`);
  lines.push(`converted: ${date}`);
  const cleanTags = tags.map((t) => t.trim().replace(/^#+/, "")).filter((t) => t !== "");
  if (cleanTags.length > 0) {
    lines.push("tags:");
    for (const tag of cleanTags) lines.push(`  - ${/^[\p{L}\p{N}_/-]+$/u.test(tag) ? tag : yamlQuote(tag)}`);
  }
  lines.push("---", "");
  return lines.join("\n");
}

export interface NoteInput {
  frontmatter: string;
  bodyLink: string;
  body: string;
}

export function buildNoteContent({ frontmatter, bodyLink, body }: NoteInput): string {
  const head = `${frontmatter}\nSource: ${bodyLink}\n`;
  const trimmed = body.replace(/^\s*\n/, "").trimEnd();
  return trimmed === "" ? head : `${head}\n${trimmed}\n`;
}
