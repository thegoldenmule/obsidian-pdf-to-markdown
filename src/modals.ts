import { type App, Modal, Setting } from "obsidian";

interface Choice<T extends string> {
  value: T;
  label: string;
  cta?: boolean;
}

/** A modal with a message and a row of buttons; resolves with the clicked value, or null if dismissed. */
class ChoiceModal<T extends string> extends Modal {
  private readonly heading: string;
  private readonly message: string;
  private readonly choices: Choice<T>[];
  private readonly done: (value: T | null) => void;
  private result: T | null = null;

  constructor(app: App, heading: string, message: string, choices: Choice<T>[], done: (value: T | null) => void) {
    super(app);
    this.heading = heading;
    this.message = message;
    this.choices = choices;
    this.done = done;
  }

  onOpen(): void {
    this.titleEl.setText(this.heading);
    this.contentEl.createEl("p", { text: this.message });
    const row = new Setting(this.contentEl);
    for (const choice of this.choices) {
      row.addButton((button) => {
        button.setButtonText(choice.label).onClick(() => {
          this.result = choice.value;
          this.close();
        });
        if (choice.cta) button.setCta();
      });
    }
  }

  onClose(): void {
    this.contentEl.empty();
    this.done(this.result);
  }
}

function choose<T extends string>(app: App, heading: string, message: string, choices: Choice<T>[]): Promise<T | null> {
  return new Promise((resolve) => new ChoiceModal(app, heading, message, choices, resolve).open());
}

export type ExistingNoteChoice = "open" | "convert" | "cancel";

export async function askExistingNote(app: App, pdfName: string, notePath: string): Promise<ExistingNoteChoice> {
  const choice = await choose<ExistingNoteChoice>(
    app,
    "Already converted",
    `${pdfName} already has a note: ${notePath}. Converting again creates another note.`,
    [
      { value: "open", label: "Open existing", cta: true },
      { value: "convert", label: "Convert again" },
      { value: "cancel", label: "Cancel" },
    ],
  );
  return choice ?? "cancel";
}

export async function confirm(app: App, heading: string, message: string, confirmLabel: string): Promise<boolean> {
  const choice = await choose(app, heading, message, [
    { value: "ok", label: confirmLabel, cta: true },
    { value: "cancel", label: "Cancel" },
  ]);
  return choice === "ok";
}
