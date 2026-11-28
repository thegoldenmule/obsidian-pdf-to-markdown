import { type App, type ButtonComponent, Notice, PluginSettingTab, Setting } from "obsidian";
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
  /** Set once the one-time "Check setup downloads the dependencies" notice has been shown. */
  setupNoticeShown: boolean;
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
  setupNoticeShown: false,
};

const SETUP_TIMEOUT_MS = 600_000;

/**
 * Approximate download sizes from PyPI, shown before anything is downloaded. Measured for the versions
 * pdf2md.py's exclude-newer date resolves (2026-11): PyMuPDF and its dependencies are 95–115 MB depending on
 * platform; the OCR packages are 50–100 MB (opencv-python is the bulk: 26 MB on macOS, 79 MB on Linux).
 */
export const BASE_DOWNLOAD_MB = 100;
export const OCR_DOWNLOAD_MB = 100;

/** Total for the button label; extra packages are of unknown size. */
function downloadSize(ocr: boolean): number {
  return BASE_DOWNLOAD_MB + (ocr ? OCR_DOWNLOAD_MB : 0);
}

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
        "Conversion runs pdf2md.py, a Python script, as an external process through uv, fully offline. " +
        `It needs PyMuPDF and its dependencies (about ${BASE_DOWNLOAD_MB} MB from PyPI) in uv's cache. Nothing is downloaded ` +
        "until you click the button under Check setup below. PDF contents never leave your machine.",
    });

    const text = (
      name: string,
      desc: string,
      key: "resourcesFolder" | "notesFolder" | "scriptPath" | "extraUvWith" | "tags",
      placeholder = "",
      changed?: () => void,
    ) =>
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
              changed?.();
            }),
        );
    const toggle = (
      name: string,
      desc: string,
      key: "autoConvert" | "keepOriginal" | "extractImages" | "enableOcr" | "sanitizeFilenames",
      changed?: (value: boolean) => void,
    ) =>
      new Setting(containerEl)
        .setName(name)
        .setDesc(desc)
        .addToggle((t) =>
          t.setValue(s[key]).onChange(async (value) => {
            s[key] = value;
            await this.plugin.saveSettings();
            changed?.(value);
          }),
        );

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
    toggle(
      "Enable OCR",
      `Recognise text in scanned PDFs with rapidocr_onnxruntime. It needs up to about ${OCR_DOWNLOAD_MB} MB more from PyPI: click the button under Check setup again after turning this on.`,
      "enableOcr",
      (on) => {
        updateCheckSetting();
        if (on) {
          new Notice(
            `PDF to Markdown: OCR needs up to about ${OCR_DOWNLOAD_MB} MB more from PyPI. Click the button under Check setup to download it; until then conversions stop with "OCR packages aren't installed yet".`,
            15_000,
          );
        }
      },
    );
    text(
      "Extra packages",
      "Comma-separated packages passed to uv run --with. Run Check setup again after changing this, so uv can download them.",
      "extraUvWith",
      "",
      () => updateCheckSetting(),
    );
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

    // The only place the plugin lets uv download anything. Conversions run uv with --offline.
    const checkSetting = new Setting(containerEl).setName("Check setup");
    let checkButton: ButtonComponent | null = null;
    const setupDesc = (): string => {
      const extras = splitList(s.extraUvWith);
      const parts = [`PyMuPDF and its dependencies (about ${BASE_DOWNLOAD_MB} MB)`];
      if (s.enableOcr) parts.push(`the OCR packages (up to about ${OCR_DOWNLOAD_MB} MB)`);
      if (extras.length > 0) parts.push(`your extra packages (${extras.join(", ")})`);
      return (
        `Runs uv with network access to download ${parts.join(", ")} from PyPI into uv's cache, ` +
        "plus a Python build if uv has none, then checks that the converter starts. " +
        "Conversions never download anything, so run this once after installing, and again after turning on OCR, " +
        "changing extra packages, or updating the plugin or uv."
      );
    };
    const updateCheckSetting = () => {
      checkSetting.setDesc(setupDesc());
      checkButton?.setButtonText(`Download dependencies (~${downloadSize(s.enableOcr)} MB)`);
    };
    checkSetting.addButton((b) => {
      checkButton = b;
      b.onClick(async () => {
        b.setDisabled(true);
        const notice = new Notice(
          `PDF to Markdown: uv is downloading any missing dependencies from PyPI (up to about ${downloadSize(s.enableOcr)} MB)…`,
          0,
        );
        try {
          const version = await checkSetup({
            uvPath: await this.plugin.getUvPath(),
            scriptPath: this.plugin.getScriptPath(),
            ocr: s.enableOcr,
            extraWith: splitList(s.extraUvWith),
            timeoutMs: SETUP_TIMEOUT_MS,
          });
          checkSetting.setDesc(`Ready: ${version}. Conversions now run offline.`);
          this.plugin.setupSucceeded();
          new Notice(`PDF to Markdown is ready: ${version}`);
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          checkSetting.setDesc(`Failed: ${message}`);
          new Notice(`PDF to Markdown setup failed: ${message}`, 10_000);
        } finally {
          notice.hide();
          b.setDisabled(false);
        }
      });
    });
    updateCheckSetting();
  }
}
