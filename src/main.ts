import { FileSystemAdapter, Notice, Platform, Plugin, TFile, type TAbstractFile, normalizePath } from "obsidian";
import PDF2MD_SOURCE from "virtual:pdf2md";
import os from "node:os";
import { expandHome } from "./core/paths.ts";
import { askExistingNote, confirm } from "./modals.ts";
import { type Outcome, Pipeline, isPdf } from "./pipeline.ts";
import { DEFAULT_SETTINGS, type PdfToMdSettings, PdfToMdSettingTab } from "./settings.ts";
import { detectUvOnThisMachine, resolveUv } from "./uv.ts";

export default class PdfToMarkdownPlugin extends Plugin {
  settings: PdfToMdSettings = { ...DEFAULT_SETTINGS };
  private pipeline: Pipeline | null = null;
  private detectedUv: string | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.addSettingTab(new PdfToMdSettingTab(this.app, this));

    if (!Platform.isDesktopApp || !(this.app.vault.adapter instanceof FileSystemAdapter)) {
      new Notice("PDF to Markdown only works in the desktop app.");
      return;
    }
    await this.materialiseScript();

    const pipeline = new Pipeline(this);
    this.pipeline = pipeline;

    // Registered after layout-ready so the initial vault scan does not count as new files.
    this.app.workspace.onLayoutReady(() => {
      this.registerEvent(
        this.app.vault.on("create", (file) => {
          if (file instanceof TFile) pipeline.onCreate(file);
        }),
      );
    });

    this.addCommand({
      id: "convert-active-pdf",
      name: "Convert PDF to Markdown",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || !isPdf(file)) return false;
        if (!checking) void this.convertManually(file);
        return true;
      },
    });

    this.addCommand({
      id: "convert-all-pdfs",
      name: "Convert all PDFs without a note…",
      callback: () => void this.convertAll(),
    });

    this.registerEvent(
      this.app.workspace.on("file-menu", (menu, file) => {
        if (!(file instanceof TFile) || !isPdf(file)) return;
        menu.addItem((item) =>
          item
            .setTitle("Convert to Markdown")
            .setIcon("file-text")
            .onClick(() => void this.convertManually(file)),
        );
      }),
    );

    this.registerEvent(
      this.app.workspace.on("files-menu", (menu, files) => {
        const pdfs = pdfFiles(files);
        if (pdfs.length === 0) return;
        menu.addItem((item) =>
          item
            .setTitle(`Convert ${pdfs.length} PDF${pdfs.length === 1 ? "" : "s"} to Markdown`)
            .setIcon("file-text")
            .onClick(() => void this.convertMany(pdfs)),
        );
      }),
    );
  }

  onunload(): void {
    this.pipeline?.dispose();
    this.pipeline = null;
  }

  async loadSettings(): Promise<void> {
    const saved = ((await this.loadData()) ?? {}) as Partial<PdfToMdSettings>;
    this.settings = { ...DEFAULT_SETTINGS, ...saved };
    if (!Number.isFinite(this.settings.timeoutSeconds) || this.settings.timeoutSeconds <= 0) {
      this.settings.timeoutSeconds = DEFAULT_SETTINGS.timeoutSeconds;
    }
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  async getUvPath(): Promise<string> {
    return resolveUv(this.settings.uvPath, async () => {
      this.detectedUv ??= await detectUvOnThisMachine();
      return this.detectedUv;
    });
  }

  private pluginDir(): string {
    return this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
  }

  /** Absolute path of the pdf2md.py to run. */
  getScriptPath(): string {
    const configured = this.settings.scriptPath.trim();
    if (configured !== "") return expandHome(configured, os.homedir());
    const adapter = this.app.vault.adapter as FileSystemAdapter;
    return adapter.getFullPath(normalizePath(`${this.pluginDir()}/pdf2md.py`));
  }

  /** The community installer only ships main.js and manifest.json, so the script travels inside main.js. */
  private async materialiseScript(): Promise<void> {
    if (PDF2MD_SOURCE === "") {
      console.warn("PDF to Markdown: development build without bundled pdf2md.py; using the file in the plugin folder.");
      return;
    }
    const adapter = this.app.vault.adapter;
    const path = normalizePath(`${this.pluginDir()}/pdf2md.py`);
    try {
      const current = (await adapter.exists(path)) ? await adapter.read(path) : null;
      if (current !== PDF2MD_SOURCE) await adapter.write(path, PDF2MD_SOURCE);
    } catch (e) {
      console.error("PDF to Markdown: could not write pdf2md.py", e);
    }
  }

  private async convertManually(file: TFile): Promise<void> {
    if (!this.pipeline) return;
    const existing = this.pipeline.findExistingNotes(file);
    if (existing.length > 0) {
      const choice = await askExistingNote(this.app, file.name, existing[0]!.path);
      if (choice === "open") await this.app.workspace.getLeaf(false).openFile(existing[0]!);
      if (choice !== "convert") return;
    }
    await this.pipeline.convert(file, "manual");
  }

  private async convertAll(): Promise<void> {
    if (!this.pipeline) return;
    const pdfs = this.pipeline.unconvertedPdfs();
    if (pdfs.length === 0) {
      new Notice("Every PDF in the vault already has a note.");
      return;
    }
    const ok = await confirm(
      this.app,
      "Convert all PDFs",
      `Convert ${pdfs.length} PDF${pdfs.length === 1 ? "" : "s"} without a note? They run one at a time and may take a while.`,
      "Convert",
    );
    if (ok) await this.convertMany(pdfs);
  }

  private async convertMany(pdfs: TFile[]): Promise<void> {
    if (!this.pipeline) return;
    const pipeline = this.pipeline;
    const outcomes = await Promise.all(pdfs.map((pdf) => pipeline.convert(pdf, "bulk")));
    const count = (o: Outcome) => outcomes.filter((x) => x === o).length;
    new Notice(
      `PDF to Markdown: converted ${count("converted")}, skipped ${count("skipped")} (already converted or busy), failed ${count("failed")}.`,
      10_000,
    );
  }
}

function pdfFiles(files: TAbstractFile[]): TFile[] {
  return files.filter((f): f is TFile => f instanceof TFile && isPdf(f));
}
