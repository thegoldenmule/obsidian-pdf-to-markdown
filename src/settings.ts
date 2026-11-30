import {
  type App,
  type ButtonComponent,
  Notice,
  PluginSettingTab,
  Setting,
  type SettingDefinitionBase,
  type SettingDefinitionControl,
  type SettingDefinitionEmpty,
  type SettingDefinitionItem,
} from "obsidian";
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

const TEXT_KEYS = ["resourcesFolder", "notesFolder", "uvPath", "scriptPath", "extraUvWith", "tags"] as const;
const TOGGLE_KEYS = ["autoConvert", "keepOriginal", "extractImages", "enableOcr", "sanitizeFilenames"] as const;
type TextKey = (typeof TEXT_KEYS)[number];
type ToggleKey = (typeof TOGGLE_KEYS)[number];
/** Every setting the tab edits. */
type ControlKey = TextKey | ToggleKey | "excludedFolders" | "openAfterConvert" | "timeoutSeconds";

const OPEN_AFTER_CONVERT: Record<OpenAfterConvert, string> = {
  never: "Never",
  manual: "When converted from a command or menu",
  always: "Always",
};

const isTextKey = (key: string): key is TextKey => (TEXT_KEYS as readonly string[]).includes(key);
const isToggleKey = (key: string): key is ToggleKey => (TOGGLE_KEYS as readonly string[]).includes(key);
const isOpenAfterConvert = (value: unknown): value is OpenAfterConvert =>
  typeof value === "string" && Object.prototype.hasOwnProperty.call(OPEN_AFTER_CONVERT, value);

/**
 * A row drawn by our own code (a text field with a button, or a button whose description changes).
 * Its render callback takes only the Setting, so the same row works in Obsidian's declarative
 * settings (1.13+, where it is a SettingDefinitionRender) and in the display() fallback for older versions.
 */
interface RenderRow extends SettingDefinitionBase {
  render: (setting: Setting) => void;
  control?: never;
  action?: never;
}

type Row = SettingDefinitionControl<ControlKey> | SettingDefinitionEmpty | RenderRow;

interface Section {
  heading?: string;
  items: Row[];
}

/**
 * Settings are declared once, in sections(). On Obsidian 1.13 and later, getSettingDefinitions() hands them to
 * Obsidian, which renders them and indexes them for settings search, and does not call display(). On older
 * versions, which don't know getSettingDefinitions(), display() renders the same definitions itself.
 */
export class PdfToMdSettingTab extends PluginSettingTab {
  private readonly plugin: PdfToMarkdownPlugin;
  /** The rendered Check setup row and its button, so OCR and extra-package changes can update them. */
  private checkSetting: Setting | null = null;
  private checkButton: ButtonComponent | null = null;

  constructor(app: App, plugin: PdfToMarkdownPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    return this.sections().map(({ heading, items }) => ({ type: "group", heading, items }));
  }

  getControlValue(key: string): unknown {
    return this.readValue(key);
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    await this.writeValue(key, value);
  }

  /** Fallback for Obsidian before 1.13, which calls display() instead of getSettingDefinitions(). */
  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    for (const section of this.sections()) {
      if (section.heading) new Setting(containerEl).setName(section.heading).setHeading();
      for (const row of section.items) this.renderRow(containerEl, row);
    }
  }

  private readValue(key: string): unknown {
    const s = this.plugin.settings;
    return Object.prototype.hasOwnProperty.call(s, key) ? s[key as keyof PdfToMdSettings] : undefined;
  }

  /** Validates and saves one setting, then applies its side effects. */
  private async writeValue(key: string, value: unknown): Promise<void> {
    const s = this.plugin.settings;
    if (isTextKey(key) && typeof value === "string") s[key] = value.trim();
    else if (isToggleKey(key) && typeof value === "boolean") s[key] = value;
    else if (key === "excludedFolders" && typeof value === "string") s.excludedFolders = value;
    else if (key === "openAfterConvert" && isOpenAfterConvert(value)) s.openAfterConvert = value;
    else if (key === "timeoutSeconds" && validTimeout(value)) s.timeoutSeconds = value;
    else return;
    await this.plugin.saveSettings();

    if (key === "extraUvWith") this.updateCheckSetting();
    if (key === "enableOcr") {
      this.updateCheckSetting();
      if (value === true) {
        new Notice(
          `PDF to Markdown: OCR needs up to about ${OCR_DOWNLOAD_MB} MB more from PyPI. Click the button under Check setup to download it; until then conversions stop with "OCR packages aren't installed yet".`,
          15_000,
        );
      }
    }
  }

  private sections(): Section[] {
    return [
      {
        items: [
          {
            name: "How conversion works",
            desc:
              "Conversion runs pdf2md.py, a Python script, as an external process through uv, fully offline. " +
              `It needs PyMuPDF and its dependencies (about ${BASE_DOWNLOAD_MB} MB from PyPI) in uv's cache. Nothing is downloaded ` +
              "until you click the button under Check setup below. PDF contents never leave your machine.",
            searchable: false,
          },
          {
            name: "Resources folder",
            desc: "Converted PDFs are filed here. Leave blank for “Resources”; “/” is the vault root.",
            control: { type: "text", key: "resourcesFolder", placeholder: "Resources" },
          },
          {
            name: "Convert new PDFs automatically",
            desc: "Convert every PDF added to the vault. When off, use the command or the file menu.",
            control: { type: "toggle", key: "autoConvert" },
          },
          {
            name: "Keep original PDF",
            desc: "Copy the PDF into the resources folder instead of moving it.",
            control: { type: "toggle", key: "keepOriginal" },
          },
          {
            name: "Notes folder",
            desc: "For PDFs already inside the resources folder that no note embeds: where their notes go. A PDF embedded in a note gets its note next to that note. Leave blank to put the note next to the PDF.",
            control: { type: "text", key: "notesFolder" },
          },
          {
            name: "Excluded folders",
            desc: "One folder per line. PDFs in these folders are ignored by automatic and bulk conversion.",
            control: { type: "textarea", key: "excludedFolders" },
          },
          {
            name: "Sanitize file names",
            desc: "Replace # ^ | \\ : with “-” and [ ] with ( ) so links to the files work.",
            control: { type: "toggle", key: "sanitizeFilenames" },
          },
        ],
      },
      {
        heading: "Notes",
        items: [
          {
            name: "Open note after converting",
            control: { type: "dropdown", key: "openAfterConvert", options: OPEN_AFTER_CONVERT },
          },
          {
            name: "Tags",
            desc: "Comma-separated tags added to new notes.",
            control: { type: "text", key: "tags", placeholder: "pdf" },
          },
          {
            name: "Extract images",
            desc: "Save images from the PDF into a “<name>-images” folder in the resources folder and embed them in the note.",
            control: { type: "toggle", key: "extractImages" },
          },
        ],
      },
      {
        heading: "Converter",
        items: [
          {
            name: "uv path",
            desc: UV_PATH_DESC,
            aliases: ["Detect uv"],
            render: (setting) => this.renderUvPath(setting),
          },
          {
            name: "Script path",
            desc: "Leave blank to use the pdf2md.py bundled with the plugin.",
            control: { type: "text", key: "scriptPath", placeholder: "bundled" },
          },
          {
            name: "Enable OCR",
            desc: `Recognise text in scanned PDFs with rapidocr_onnxruntime. It needs up to about ${OCR_DOWNLOAD_MB} MB more from PyPI: click the button under Check setup again after turning this on.`,
            control: { type: "toggle", key: "enableOcr" },
          },
          {
            name: "Extra packages",
            desc: "Comma-separated packages passed to uv run --with. Run Check setup again after changing this, so uv can download them.",
            control: { type: "text", key: "extraUvWith" },
          },
          {
            name: "Timeout (seconds)",
            control: {
              type: "number",
              key: "timeoutSeconds",
              min: 1,
              step: 1,
              validate: (value) => (validTimeout(value) ? undefined : "Enter a whole number of seconds, 1 or more."),
            },
          },
          {
            name: "Check setup",
            desc: this.setupDesc(),
            aliases: ["Download dependencies"],
            render: (setting) => this.renderCheckSetup(setting),
          },
        ],
      },
      {
        heading: "Existing PDFs",
        items: [
          {
            name: "Convert existing PDFs",
            desc:
              "Convert every PDF in the vault that doesn't have a note yet, one at a time, the same way new PDFs are converted. " +
              "Excluded folders are skipped. You confirm the count before anything changes. Also available as the command " +
              "\"Convert all PDFs without a note…\".",
            aliases: ["Convert all PDFs", "Bulk convert"],
            render: (setting) => {
              setting.addButton((b) =>
                b.setButtonText("Convert existing PDFs…").onClick(() => void this.plugin.convertAll()),
              );
            },
          },
        ],
      },
    ];
  }

  /** Draws one row in the display() fallback, the way Obsidian 1.13+ draws it from the definition. */
  private renderRow(containerEl: HTMLElement, row: Row): void {
    const setting = new Setting(containerEl).setName(row.name);
    if (row.desc !== undefined) setting.setDesc(row.desc);
    if (row.render) {
      row.render(setting);
      return;
    }
    const control = row.control;
    if (!control) return;
    const save = (value: unknown) => void this.writeValue(control.key, value);
    const current = this.readValue(control.key);
    switch (control.type) {
      case "text":
        setting.addText((t) =>
          t
            .setPlaceholder(control.placeholder ?? "")
            .setValue(typeof current === "string" ? current : "")
            .onChange(save),
        );
        break;
      case "textarea":
        setting.addTextArea((t) =>
          t
            .setPlaceholder(control.placeholder ?? "")
            .setValue(typeof current === "string" ? current : "")
            .onChange(save),
        );
        break;
      case "toggle":
        setting.addToggle((t) => t.setValue(current === true).onChange(save));
        break;
      case "dropdown":
        setting.addDropdown((d) =>
          d
            .addOptions(control.options)
            .setValue(typeof current === "string" ? current : "")
            .onChange(save),
        );
        break;
      case "number":
        setting.addText((t) =>
          t.setValue(typeof current === "number" ? String(current) : "").onChange((value) => save(Number(value.trim()))),
        );
        break;
      default:
        console.warn(`PDF to Markdown: no fallback for a ${control.type} setting`);
    }
  }

  private renderUvPath(setting: Setting): void {
    setting
      .addText((t) =>
        t
          .setPlaceholder("autodetect")
          .setValue(this.plugin.settings.uvPath)
          .onChange((value) => void this.writeValue("uvPath", value)),
      )
      .addButton((b) =>
        b.setButtonText("Detect").onClick(async () => {
          b.setDisabled(true);
          try {
            const found = await detectUvOnThisMachine();
            setting.setDesc(
              found
                ? `Detected: ${found}`
                : "uv not found in the usual install folders. Install it from https://docs.astral.sh/uv/, or, if it is installed somewhere else, enter its full path here.",
            );
          } finally {
            b.setDisabled(false);
          }
        }),
      );
  }

  private setupDesc(): string {
    const s = this.plugin.settings;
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
  }

  private updateCheckSetting(): void {
    this.checkSetting?.setDesc(this.setupDesc());
    this.checkButton?.setButtonText(`Download dependencies (~${downloadSize(this.plugin.settings.enableOcr)} MB)`);
  }

  // The only place the plugin lets uv download anything. Conversions run uv with --offline.
  private renderCheckSetup(setting: Setting): void {
    this.checkSetting = setting;
    setting.addButton((b) => {
      this.checkButton = b;
      b.onClick(async () => {
        const s = this.plugin.settings;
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
          setting.setDesc(`Ready: ${version}. Conversions now run offline.`);
          this.plugin.setupSucceeded();
          new Notice(`PDF to Markdown is ready: ${version}`);
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          setting.setDesc(`Failed: ${message}`);
          new Notice(`PDF to Markdown setup failed: ${message}`, 10_000);
        } finally {
          notice.hide();
          b.setDisabled(false);
        }
      });
    });
    this.updateCheckSetting();
  }
}

const UV_PATH_DESC =
  "Leave blank to look for uv in the usual install folders: /opt/homebrew/bin, ~/.local/bin, /usr/local/bin, ~/.cargo/bin and /usr/bin " +
  "(on Windows, %USERPROFILE%\\.local\\bin and %USERPROFILE%\\.cargo\\bin). If uv is installed somewhere else, enter its full path. " +
  "Detect shows which uv the plugin finds.";

function validTimeout(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}
