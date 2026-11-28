// Orchestrates one PDF: wait for the copy to finish, convert, file the PDF, write the note.
import { FileSystemAdapter, MarkdownView, Notice, Platform, type TFile, TFolder, getLinkpath, normalizePath } from "obsidian";
import { ConversionError, type ConverterResult, runConverter } from "./converter.ts";
import { type Backlink, type OpenNote, chooseEmbedder, linksTo } from "./core/embedder.ts";
import { buildFrontmatter, buildNoteContent, formatDate } from "./core/note.ts";
import {
  isExcluded,
  isInFolder,
  normalizeFolder,
  parentFolder,
  pathKey,
  pathSet,
  resolveResourcesFolder,
  sanitizeFilename,
  splitList,
  uniquePath,
} from "./core/paths.ts";
import { pollFor, waitForStableSize } from "./core/stable.ts";
import type PdfToMarkdownPlugin from "./main.ts";

/** auto: vault create event; manual: single-file command/menu; bulk: multi-select or "convert all". */
export type Trigger = "auto" | "manual" | "bulk";
/** needs_setup: uv's cache lacks the dependencies (the user hasn't run Check setup); the PDF is untouched. */
export type Outcome = "converted" | "skipped" | "failed" | "needs_setup";

const IGNORE_CREATE_MS = 10_000;
/** How long to wait for a dropped PDF's embed to appear in an editor or the metadata cache. */
const LINK_POLL_MS = 5000;
const LINK_POLL_INTERVAL_MS = 500;
const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

/** normalizePath() for a vault folder, keeping the root as "" (normalizePath would turn it into "/"). */
function vaultFolder(folder: string): string {
  return folder === "" ? "" : normalizePath(folder);
}

/** The resources folder from the user's setting, as a normalised vault path. */
function resourcesFolder(setting: string): string {
  return vaultFolder(resolveResourcesFolder(setting));
}

export function isPdf(file: { extension: string }): boolean {
  return file.extension.toLowerCase() === "pdf";
}

export class Pipeline {
  private readonly plugin: PdfToMarkdownPlugin;
  private readonly abort = new AbortController();
  private tail: Promise<unknown> = Promise.resolve();
  private readonly inFlight = new Set<TFile>();
  /** Path keys of PDFs we are copying ourselves (keep-original mode); their create events are ignored. */
  private readonly ignoreCreate = new Set<string>();
  /** The user message of the last "not set up" failure, for bulk conversion's summary. */
  setupProblem: string | null = null;

  constructor(plugin: PdfToMarkdownPlugin) {
    this.plugin = plugin;
  }

  private get app() {
    return this.plugin.app;
  }

  private get settings() {
    return this.plugin.settings;
  }

  dispose(): void {
    this.abort.abort();
    this.ignoreCreate.clear();
  }

  /** Handler for vault "create" events. */
  onCreate(file: TFile): void {
    if (!isPdf(file)) return;
    const key = pathKey(file.path);
    if (this.ignoreCreate.delete(key)) return;
    if (!this.settings.autoConvert || isExcluded(file.path, this.settings.excludedFolders)) return;
    void this.convert(file, "auto");
  }

  /** The PDFs `note`'s `source` frontmatter property links to. */
  private sourcePdfs(note: TFile): TFile[] {
    const { metadataCache } = this.app;
    const pdfs: TFile[] = [];
    for (const link of metadataCache.getFileCache(note)?.frontmatterLinks ?? []) {
      if (link.key !== "source" && !link.key.startsWith("source.")) continue;
      const target = metadataCache.getFirstLinkpathDest(getLinkpath(link.link), note.path);
      if (target && isPdf(target)) pdfs.push(target);
    }
    return pdfs;
  }

  /** Markdown notes that link to the PDF at `pdfPath`, from the metadata cache's resolved links. */
  private linkingNotes(pdfPath: string): TFile[] {
    const { metadataCache, vault } = this.app;
    const notes: TFile[] = [];
    for (const [source, targets] of Object.entries(metadataCache.resolvedLinks)) {
      if (targets[pdfPath] === undefined) continue;
      const note = vault.getFileByPath(source);
      if (note && note.extension === "md") notes.push(note);
    }
    return notes;
  }

  /** The notes converted from this PDF: notes linking to it whose `source` property is a link to it. */
  findExistingNotes(pdf: TFile): TFile[] {
    return this.linkingNotes(pdf.path).filter((note) => this.sourcePdfs(note).includes(pdf));
  }

  /**
   * PDFs in the vault without a note, outside excluded folders. Lists the vault's files, so it is called only
   * from the "Convert all PDFs without a note…" command, when the user runs it.
   */
  unconvertedPdfs(): TFile[] {
    const { metadataCache, vault } = this.app;
    // One pass over the link graph instead of one per PDF: notes that link to a PDF, and the PDFs their source links name.
    const converted = new Set<TFile>();
    for (const [source, targets] of Object.entries(metadataCache.resolvedLinks)) {
      if (!Object.keys(targets).some((target) => target.toLowerCase().endsWith(".pdf"))) continue;
      const note = vault.getFileByPath(source);
      if (note && note.extension === "md") for (const pdf of this.sourcePdfs(note)) converted.add(pdf);
    }
    return vault.getFiles().filter((f) => isPdf(f) && !converted.has(f) && !isExcluded(f.path, this.settings.excludedFolders));
  }

  /** Queue a PDF for conversion. Conversions run one at a time. */
  async convert(file: TFile, trigger: Trigger): Promise<Outcome> {
    if (this.inFlight.has(file)) {
      if (trigger === "manual") new Notice(`${file.name} is already being converted.`);
      return "skipped";
    }
    this.inFlight.add(file);
    try {
      let embedder: TFile | null = null;
      if (trigger === "auto") {
        if (!(await this.waitUntilCopied(file))) return "skipped";
        embedder = await this.waitForEmbedder(file);
      }
      return await this.serial(() => this.process(file, trigger, embedder));
    } finally {
      this.inFlight.delete(file);
    }
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.tail.then(task);
    this.tail = run.catch(() => undefined);
    return run;
  }

  private stillExists(file: TFile): boolean {
    return this.app.vault.getFileByPath(file.path) === file;
  }

  private async waitUntilCopied(file: TFile): Promise<boolean> {
    try {
      const { stable } = await waitForStableSize(() => this.app.vault.adapter.stat(file.path), sleep);
      if (!stable) console.debug(`PDF to Markdown: ${file.path} is still changing; converting anyway`);
    } catch {
      return false; // deleted while being copied
    }
    return !this.abort.signal.aborted && this.stillExists(file);
  }

  /** Markdown notes open in editors, the active one first, with their current (possibly unsaved) text. */
  private openNotes(): OpenNote[] {
    const { workspace } = this.app;
    const views: MarkdownView[] = [];
    const active = workspace.getActiveViewOfType(MarkdownView);
    if (active) views.push(active);
    for (const leaf of workspace.getLeavesOfType("markdown")) {
      if (leaf.view instanceof MarkdownView && !views.includes(leaf.view)) views.push(leaf.view);
    }
    return views.flatMap((view) => (view.file ? [{ path: view.file.path, text: view.getViewData() }] : []));
  }

  private resolveLink = (linkpath: string, sourcePath: string): string | null =>
    this.app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath)?.path ?? null;

  /**
   * The note the PDF is embedded in: an open note whose editor text links to it (the active note first),
   * else the most recently modified note linking to it in the metadata cache. The PDF's own converted notes don't count.
   */
  private findEmbedder(pdf: TFile, ignore: (path: string) => boolean): TFile | null {
    const backlinks: Backlink[] = this.linkingNotes(pdf.path).map((note) => ({ path: note.path, mtime: note.stat?.mtime ?? 0 }));
    const path = chooseEmbedder({ pdfPath: pdf.path, openNotes: this.openNotes(), backlinks, resolve: this.resolveLink, ignore });
    return path === null ? null : this.app.vault.getFileByPath(path);
  }

  private convertedNoteFilter(pdf: TFile): (path: string) => boolean {
    return pathSet(this.findExistingNotes(pdf).map((n) => n.path));
  }

  /**
   * A PDF dropped onto a note lands in the attachment folder before the editor has saved the embed,
   * so poll the open editors and the metadata cache for a few seconds. Only PDFs already in the resources folder need this.
   */
  private async waitForEmbedder(pdf: TFile): Promise<TFile | null> {
    if (!isInFolder(pdf.path, resourcesFolder(this.settings.resourcesFolder))) return null;
    const ignore = this.convertedNoteFilter(pdf);
    return pollFor(() => this.findEmbedder(pdf, ignore), sleep, {
      intervalMs: LINK_POLL_INTERVAL_MS,
      maxMs: LINK_POLL_MS,
      cancelled: () => this.abort.signal.aborted || !this.stillExists(pdf),
    });
  }

  /**
   * Obsidian updates links on rename from the metadata cache, which misses an embed still unsaved in an editor.
   * Before renaming, wait briefly until every open note that links to the PDF has been saved and indexed.
   */
  private async waitForLinksIndexed(pdf: TFile): Promise<void> {
    const pending = () =>
      this.openNotes()
        .filter((n) => linksTo(n, pdf.path, this.resolveLink) && this.app.metadataCache.resolvedLinks[n.path]?.[pdf.path] === undefined)
        .map((n) => n.path);
    const done = await pollFor(() => (pending().length === 0 ? true : null), sleep, {
      intervalMs: LINK_POLL_INTERVAL_MS,
      maxMs: LINK_POLL_MS,
      cancelled: () => this.abort.signal.aborted,
    });
    if (!done) console.debug(`PDF to Markdown: ${pending().join(", ")} not saved yet; links to ${pdf.path} there may not be updated`);
  }

  /**
   * An `exists` predicate for collision checks on new names in `folder`: the folder's own children, found
   * segment by segment ignoring case and normalisation, as the file system does on macOS and Windows.
   */
  private pathExists(folder: string): (path: string) => boolean {
    let current: TFolder | null = this.app.vault.getRoot();
    for (const segment of folder === "" ? [] : folder.split("/")) {
      const key = pathKey(segment);
      current = current.children.find((c): c is TFolder => c instanceof TFolder && pathKey(c.name) === key) ?? null;
      if (!current) return () => false;
    }
    return pathSet(current.children.map((c) => c.path));
  }

  private async ensureFolder(folder: string): Promise<void> {
    if (folder === "") return;
    const segments = folder.split("/");
    for (let i = 1; i <= segments.length; i++) {
      const path = segments.slice(0, i).join("/");
      if (this.app.vault.getAbstractFileByPath(path)) continue;
      try {
        await this.app.vault.createFolder(path);
      } catch (e) {
        // Exists on disk under another case, or was just created by someone else.
        if (!(await this.app.vault.adapter.exists(path))) throw e;
      }
    }
  }

  private async process(file: TFile, trigger: Trigger, embedder: TFile | null = null): Promise<Outcome> {
    const adapter = this.app.vault.adapter;
    const temp = this.plugin.tempFiles;
    if (this.abort.signal.aborted || !Platform.isDesktopApp || !(adapter instanceof FileSystemAdapter) || !temp) return "skipped";
    if (!this.stillExists(file)) return "skipped";
    // Manual conversions ask about existing notes before queueing; everything else skips them
    // (also covers a sync client delivering the PDF and its note together).
    if (trigger !== "manual" && this.findExistingNotes(file).length > 0) return "skipped";

    const s = this.settings;
    const resources = resourcesFolder(s.resourcesFolder);
    const baseName = (f: TFile) => (s.sanitizeFilenames ? sanitizeFilename(f.basename) : f.basename);

    let imagesDir: string | undefined;
    if (s.extractImages) {
      imagesDir = normalizePath(uniquePath(resources, `${baseName(file)}-images`, "", this.pathExists(resources)));
      await this.ensureFolder(resources);
    }

    const progress = new Notice(`Converting ${file.name}…`, 0);
    let result: ConverterResult;
    try {
      result = await runConverter({
        uvPath: await this.plugin.getUvPath(),
        scriptPath: this.plugin.getScriptPath(),
        pdfAbsPath: adapter.getFullPath(file.path),
        imagesDirAbs: imagesDir === undefined ? undefined : adapter.getFullPath(imagesDir),
        imageLinkPrefix: imagesDir,
        ocr: s.enableOcr,
        extraWith: splitList(s.extraUvWith),
        timeoutMs: s.timeoutSeconds * 1000,
        signal: this.abort.signal,
        temp,
      });
    } catch (e) {
      if (e instanceof ConversionError && e.kind === "aborted") return "failed";
      if (e instanceof ConversionError && e.kind === "not_set_up") {
        // Conversions run uv offline; it found the dependencies missing from its cache. Leave the PDF alone.
        console.warn(`PDF to Markdown: ${file.path} not converted: ${e.userMessage}`, e.stderr);
        this.setupProblem = e.userMessage;
        // Bulk conversion stops and reports once; automatic conversion reports once per session.
        if (trigger !== "bulk") {
          this.plugin.showSetupNotice(`PDF to Markdown could not convert ${file.name}. ${e.userMessage}`, { oncePerSession: trigger === "auto" });
        }
        return "needs_setup";
      }
      const message = e instanceof ConversionError ? e.userMessage : e instanceof Error ? e.message : String(e);
      new Notice(`PDF to Markdown: could not convert ${file.name}: ${message}`, 10_000);
      console.error(`PDF to Markdown: converting ${file.path} failed: ${message}`, e instanceof ConversionError ? e.stderr : e);
      return "failed";
    } finally {
      progress.hide();
    }
    for (const warning of result.meta?.warnings ?? []) console.warn(`PDF to Markdown: ${file.path}: ${warning}`);

    if (!this.stillExists(file)) {
      new Notice(`PDF to Markdown: ${file.name} was deleted during conversion; no note created.`, 10_000);
      return "failed";
    }

    // The PDF may have been renamed while converting, so recompute everything from its current path.
    const finalBase = baseName(file);
    const originalParent = parentFolder(file.path);
    const inResources = isInFolder(file.path, resources);
    let noteFolder = originalParent;
    if (inResources) {
      // Before any sanitising rename. Long-saved embeds are in the cache; the auto trigger already polled for new ones.
      const found = (embedder && this.stillExists(embedder) ? embedder : null) ?? this.findEmbedder(file, this.convertedNoteFilter(file));
      noteFolder = found ? parentFolder(found.path) : vaultFolder(normalizeFolder(s.notesFolder)) || originalParent;
    }
    const pdf = await this.filePdf(file, finalBase, resources, inResources);

    const notePath = normalizePath(uniquePath(noteFolder, finalBase, "md", this.pathExists(noteFolder)));
    const content = buildNoteContent({
      frontmatter: buildFrontmatter({
        pdfPath: pdf.path,
        pages: result.meta?.page_count,
        date: formatDate(new Date()),
        tags: splitList(s.tags),
      }),
      bodyLink: this.app.fileManager.generateMarkdownLink(pdf, notePath),
      body: result.markdown,
    });

    let note: TFile;
    try {
      await this.ensureFolder(noteFolder);
      note = await this.app.vault.create(notePath, content);
    } catch (e) {
      new Notice(`PDF to Markdown: converted ${file.name} but could not create ${notePath}: ${String(e)}`, 10_000);
      console.error(e);
      return "failed";
    }

    if (trigger !== "bulk") new Notice(`Converted → ${note.path}`);
    if (s.openAfterConvert === "always" || (s.openAfterConvert === "manual" && trigger === "manual")) {
      await this.app.workspace.getLeaf(false).openFile(note);
    }
    return "converted";
  }

  /** Move or copy the PDF into the resources folder (or just sanitise its name there). Returns the PDF the note links to. */
  private async filePdf(file: TFile, finalBase: string, resources: string, inResources: boolean): Promise<TFile> {
    const { fileManager, vault } = this.app;
    try {
      if (inResources) {
        if (finalBase !== file.basename) {
          await this.waitForLinksIndexed(file);
          await fileManager.renameFile(file, normalizePath(uniquePath(parentFolder(file.path), finalBase, "pdf", this.pathExists(parentFolder(file.path)))));
        }
        return file;
      }
      if (!this.settings.keepOriginal) await this.waitForLinksIndexed(file);
      await this.ensureFolder(resources);
      const target = normalizePath(uniquePath(resources, finalBase, "pdf", this.pathExists(resources)));
      if (!this.settings.keepOriginal) {
        await fileManager.renameFile(file, target);
        return file;
      }
      const key = pathKey(target);
      this.ignoreCreate.add(key); // before copying: the create event may fire before copy() resolves
      window.setTimeout(() => this.ignoreCreate.delete(key), IGNORE_CREATE_MS);
      return await vault.copy(file, target);
    } catch (e) {
      new Notice(`PDF to Markdown: could not file ${file.name} into ${resources || "the vault root"} (${String(e)}); linking it where it is.`, 10_000);
      console.error(e);
      return file;
    }
  }
}
