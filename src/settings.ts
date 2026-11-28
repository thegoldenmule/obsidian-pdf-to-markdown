import { type App, Notice, PluginSettingTab, Setting } from "obsidian";
import { splitList } from "./core/paths.ts";
import type PdfToMarkdownPlugin from "./main.ts";
import { checkSetup, detectUvOnThisMachine } from "./uv.ts";

export type OpenAfterConvert = "never" | "manual" | "always";

export interface PdfToMdSettings {
  /** Where PDFs are filed. Blank means "Resources"; "/" means the vault root. */
  resourcesFolder: string;
  autoConvert: boolean;
  /** false: move the PDF into the resources folder; true: copy it and leave the original. */
  keepOriginal: boolean;
  /** Folder for notes of PDFs already inside the resources folder that no note embeds. Blank: next to the PDF. */
  notesFolder: string;
  /** Newline-separated folders ignored by automatic and bulk conversion. */
  excludedFolders: string;
  /** Blank: autodetect. */
  uvPath: string;
  /** Blank: the copy of pdf2md.py in the plugin folder. */
  scriptPath: string;
  extractImages: boolean;
  enableOcr: boolean;
  /** Comma-separated extra `uv run --with` packages. */
  extraUvWith: string;
  sanitizeFilenames: boolean;
  openAfterConvert: OpenAfterConvert;
  /** Comma-separated tags for new notes. */
  tags: string;
  timeoutSeconds: number;
}

export const DEFAULT_SETTINGS: PdfToMdSettings = {
  resourcesFolder: "Resources",
  autoConvert: true,
  keepOriginal: false,
  notesFolder: "",
  excludedFolders: "",
  uvPath: "",
  scriptPath: "",
  extractImages: false,
  enableOcr: false,
  extraUvWith: "",
  sanitizeFilenames: true,
  openAfterConvert: "manual",
  tags: "",
  timeoutSeconds: 600,
};

const SETUP_TIMEOUT_MS = 600_000;

export class PdfToMdSettingTab extends PluginSettingTab {
  private readonly plugin: PdfToMarkdownPlugin;

  constructor(app: App, plugin: PdfToMarkdownPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    const s = this.plugin.settings;
    containerEl.empty();

    containerEl.createEl("p", {
      text:
        "Conversion runs pdf2md.py, a Python script, as an external process through uv. " +
        "The first conversion downloads Python packages (PyMuPDF and its dependencies, about 90 MB) " +
        "from the internet into uv's cache. PDF contents never leave your machine.",
    });

    const text = (name: string, desc: string, key: "resourcesFolder" | "notesFolder" | "scriptPath" | "extraUvWith" | "tags", placeholder = "") =>
      new Setting(containerEl)
        .setName(name)
        .setDesc(desc)
        .addText((t) =>
          t
            .setPlaceholder(placeholder)
            .setValue(s[key])
            .onChange(async (value) => {
              s[key] = value.trim();
              await this.plugin.saveSettings();
            }),
        );
    const toggle = (name: string, desc: string, key: "autoConvert" | "keepOriginal" | "extractImages" | "enableOcr" | "sanitizeFilenames") =>
      new Setting(containerEl)
        .setName(name)
        .setDesc(desc)
        .addToggle((t) =>
          t.setValue(s[key]).onChange(async (value) => {
            s[key] = value;
            await this.plugin.saveSettings();
          }),
        );

    new Setting(containerEl).setName("Filing").setHeading();
    text("Resources folder", "Converted PDFs are filed here. Leave blank for “Resources”; “/” is the vault root.", "resourcesFolder", "Resources");
    toggle("Convert new PDFs automatically", "Convert every PDF added to the vault. When off, use the command or the file menu.", "autoConvert");
    toggle("Keep original PDF", "Copy the PDF into the resources folder instead of moving it.", "keepOriginal");
    text(
      "Notes folder",
      "For PDFs already inside the resources folder that no note embeds: where their notes go. A PDF embedded in a note gets its note next to that note. Leave blank to put the note next to the PDF.",
      "notesFolder",
    );
    new Setting(containerEl)
      .setName("Excluded folders")
      .setDesc("One folder per line. PDFs in these folders are ignored by automatic and bulk conversion.")
      .addTextArea((t) =>
        t.setValue(s.excludedFolders).onChange(async (value) => {
          s.excludedFolders = value;
          await this.plugin.saveSettings();
        }),
      );
    toggle("Sanitize file names", "Replace # ^ | \\ : with “-” and [ ] with ( ) so links to the files work.", "sanitizeFilenames");

    new Setting(containerEl).setName("Notes").setHeading();
    new Setting(containerEl)
      .setName("Open note after converting")
      .addDropdown((d) =>
        d
          .addOptions({ never: "Never", manual: "When converted from a command or menu", always: "Always" })
          .setValue(s.openAfterConvert)
          .onChange(async (value) => {
            s.openAfterConvert = value as OpenAfterConvert;
            await this.plugin.saveSettings();
          }),
      );
    text("Tags", "Comma-separated tags added to new notes.", "tags", "pdf");
    toggle("Extract images", "Save images from the PDF into a “<name>-images” folder in the resources folder and embed them in the note.", "extractImages");

    new Setting(containerEl).setName("Converter").setHeading();
    const uvSetting = new Setting(containerEl)
      .setName("uv path")
      .setDesc("Leave blank to detect uv automatically.")
      .addText((t) =>
        t
          .setPlaceholder("autodetect")
          .setValue(s.uvPath)
          .onChange(async (value) => {
            s.uvPath = value.trim();
            await this.plugin.saveSettings();
          }),
      )
      .addButton((b) =>
        b.setButtonText("Detect").onClick(async () => {
          const found = await detectUvOnThisMachine();
          uvSetting.setDesc(found ? `Detected: ${found}` : "uv not found. Install it from https://docs.astral.sh/uv/ or enter its path.");
        }),
      );
    text("Script path", "Leave blank to use the pdf2md.py bundled with the plugin.", "scriptPath", "bundled");
    toggle("Enable OCR", "Recognise text in scanned PDFs. Installs rapidocr_onnxruntime on first use (larger download).", "enableOcr");
    text("Extra packages", "Comma-separated packages passed to uv run --with.", "extraUvWith");
    new Setting(containerEl)
      .setName("Timeout (seconds)")
      .addText((t) =>
        t.setValue(String(s.timeoutSeconds)).onChange(async (value) => {
          const n = Number.parseInt(value, 10);
          if (Number.isFinite(n) && n > 0) {
            s.timeoutSeconds = n;
            await this.plugin.saveSettings();
          }
        }),
      );
    const checkSetting = new Setting(containerEl)
      .setName("Check setup")
      .setDesc("Runs the converter once, downloading its Python dependencies if needed.")
      .addButton((b) =>
        b.setButtonText("Check setup").onClick(async () => {
          b.setDisabled(true);
          const notice = new Notice("Preparing Python environment (first run downloads ~90 MB)…", 0);
          try {
            const version = await checkSetup({
              uvPath: await this.plugin.getUvPath(),
              scriptPath: this.plugin.getScriptPath(),
              ocr: s.enableOcr,
              extraWith: splitList(s.extraUvWith),
              timeoutMs: SETUP_TIMEOUT_MS,
            });
            checkSetting.setDesc(`Working: ${version}`);
            new Notice(`PDF to Markdown is ready: ${version}`);
          } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            checkSetting.setDesc(`Failed: ${message}`);
            new Notice(`PDF to Markdown setup failed: ${message}`, 10_000);
          } finally {
            notice.hide();
            b.setDisabled(false);
          }
        }),
      );
  }
}
