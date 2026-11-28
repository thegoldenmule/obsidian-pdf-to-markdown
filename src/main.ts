import { type App, FileSystemAdapter, Notice, Platform, Plugin, TFile, type TAbstractFile, normalizePath } from "obsidian";
import PDF2MD_SOURCE from "virtual:pdf2md";
import os from "node:os";
import { expandHome } from "./core/paths.ts";
import { SETUP_HINT } from "./core/result.ts";
import { askExistingNote, confirm } from "./modals.ts";
import { type Outcome, Pipeline, isPdf } from "./pipeline.ts";
import { BASE_DOWNLOAD_MB, DEFAULT_SETTINGS, type PdfToMdSettings, PdfToMdSettingTab } from "./settings.ts";
import { AdapterTempFiles } from "./tempfiles.ts";
import { detectUvOnThisMachine, resolveUv } from "./uv.ts";

export default class PdfToMarkdownPlugin extends Plugin {
  settings: PdfToMdSettings = { ...DEFAULT_SETTINGS };
  private pipeline: Pipeline | null = null;
  /** The converter's per-run temp folders, in <plugin folder>/.tmp. Set on desktop only. */
  tempFiles: AdapterTempFiles | null = null;
  private detectedUv: string | null = null;
  /** Whether a "not set up" notice was shown since load (or since Check setup last succeeded). */
  private setupNoticeShownThisSession = false;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.addSettingTab(new PdfToMdSettingTab(this.app, this));

    const adapter = this.app.vault.adapter;
    if (!Platform.isDesktopApp || !(adapter instanceof FileSystemAdapter)) {
      new Notice("PDF to Markdown only works in the desktop app.");
      return;
    }
    await this.materialiseScript();
    this.tempFiles = new AdapterTempFiles(adapter, this.pluginDir());
    await this.tempFiles.removeStale();

    const pipeline = new Pipeline(this);
    this.pipeline = pipeline;

    // Registered after layout-ready so the initial vault scan does not count as new files.
    this.app.workspace.onLayoutReady(() => {
      void this.showFirstRunNotice();
      this.registerEvent(
        this.app.vault.on("create", (file) => {
          if (file instanceof TFile) pipeline.onCreate(file);
        }),
      );
    });

    this.addCommand({
      id: "convert-active-pdf",
      name: "Convert current PDF",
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

  /** Once per install: conversions run offline, so nothing works until the user runs Check setup. */
  private async showFirstRunNotice(): Promise<void> {
    if (this.settings.setupNoticeShown) return;
    this.settings.setupNoticeShown = true;
    await this.saveSettings();
    this.showSetupNotice(
      "PDF to Markdown needs a one-time setup download before it can convert PDFs: uv fetches PyMuPDF and its " +
        `dependencies (about ${BASE_DOWNLOAD_MB} MB) from PyPI. Nothing is downloaded until you start it. ${SETUP_HINT}`,
      { duration: 0 },
    );
  }

  /**
   * A notice that points to Check setup, with a button that opens this plugin's settings tab when the app
   * exposes a way to do that. oncePerSession: skip it if one was already shown (automatic conversions).
   */
  showSetupNotice(message: string, o: { oncePerSession?: boolean; duration?: number } = {}): void {
    if (o.oncePerSession) {
      if (this.setupNoticeShownThisSession) return;
      this.setupNoticeShownThisSession = true;
    }
    const settings = settingsWindow(this.app);
    const fragment = createFragment((f) => {
      f.createDiv({ text: message });
      if (!settings) return;
      f.createDiv({}, (row) => {
        row.createEl("button", { text: "Open settings" }, (button) => {
          button.addEventListener("click", () => {
            settings.open();
            settings.openTabById(this.manifest.id);
          });
        });
      });
    });
    new Notice(fragment, o.duration ?? 15_000);
  }

  /** Called by the settings tab when Check setup succeeds, so a later failure is reported again. */
  setupSucceeded(): void {
    this.setupNoticeShownThisSession = false;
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
      console.debug("PDF to Markdown: development build without bundled pdf2md.py; using the file in the plugin folder.");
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

  /** The "Convert all PDFs without a note…" command: the only place the plugin lists the vault's files. */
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

  /** Converts one at a time and stops at the first PDF that fails because Check setup hasn't been run. */
  private async convertMany(pdfs: TFile[]): Promise<void> {
    if (!this.pipeline) return;
    const pipeline = this.pipeline;
    const outcomes: Outcome[] = [];
    for (const pdf of pdfs) {
      const outcome = await pipeline.convert(pdf, "bulk");
      outcomes.push(outcome);
      if (outcome === "needs_setup") break;
    }
    const count = (o: Outcome) => outcomes.filter((x) => x === o).length;
    if (count("needs_setup") > 0) {
      const converted = count("converted");
      this.showSetupNotice(
        `PDF to Markdown stopped after ${outcomes.length} of ${pdfs.length} PDF${pdfs.length === 1 ? "" : "s"}` +
          `${converted > 0 ? ` (${converted} converted)` : ""}. ${pipeline.setupProblem ?? SETUP_HINT}`,
      );
      return;
    }
    new Notice(
      `PDF to Markdown: converted ${count("converted")}, skipped ${count("skipped")} (already converted or busy), failed ${count("failed")}.`,
      10_000,
    );
  }
}

/** The part of Obsidian's settings window this plugin uses. Not in the public API, so it is checked before use. */
interface SettingsWindow {
  open(): void;
  openTabById(id: string): unknown;
}

function settingsWindow(app: App): SettingsWindow | null {
  const setting = (app as App & { setting?: Partial<SettingsWindow> }).setting;
  if (typeof setting?.open !== "function" || typeof setting.openTabById !== "function") return null;
  return setting as SettingsWindow;
}

function pdfFiles(files: TAbstractFile[]): TFile[] {
  return files.filter((f): f is TFile => f instanceof TFile && isPdf(f));
}
