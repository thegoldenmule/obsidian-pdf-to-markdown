// The converter's temp files (out.md, meta.json), kept in <plugin folder>/.tmp/<random>/ and handled only
// through the vault adapter, so the plugin never touches the file system directly.
import { type FileSystemAdapter, normalizePath } from "obsidian";
import type { TempDir, TempFiles } from "./converter.ts";

export class AdapterTempFiles implements TempFiles {
  private readonly adapter: FileSystemAdapter;
  /** Vault-relative path of the .tmp folder inside the plugin's folder. */
  readonly root: string;

  constructor(adapter: FileSystemAdapter, pluginDir: string) {
    this.adapter = adapter;
    this.root = normalizePath(`${pluginDir}/.tmp`);
  }

  async create(): Promise<TempDir> {
    const { adapter } = this;
    if (!(await adapter.exists(this.root))) await adapter.mkdir(this.root);
    let dir: string;
    do {
      dir = normalizePath(`${this.root}/${randomName()}`);
    } while (await adapter.exists(dir));
    await adapter.mkdir(dir);
    const file = (name: string) => normalizePath(`${dir}/${name}`);
    return {
      absPath: (name) => adapter.getFullPath(file(name)),
      read: (name) => adapter.read(file(name)),
      remove: async () => {
        try {
          await adapter.rmdir(dir, true);
        } catch (e) {
          console.debug(`PDF to Markdown: could not remove ${dir}`, e);
        }
      },
    };
  }

  /** Removes the .tmp folder left behind by runs that were interrupted (Obsidian quit or crashed mid-conversion). */
  async removeStale(): Promise<void> {
    try {
      if (await this.adapter.exists(this.root)) await this.adapter.rmdir(this.root, true);
    } catch (e) {
      console.debug(`PDF to Markdown: could not remove ${this.root}`, e);
    }
  }
}

function randomName(): string {
  return `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
