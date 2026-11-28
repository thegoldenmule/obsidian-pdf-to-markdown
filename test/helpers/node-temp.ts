// A node fs TempFiles for tests. The plugin itself uses AdapterTempFiles (src/tempfiles.ts), which goes through
// Obsidian's vault adapter; this file is never bundled into main.js.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TempDir, TempFiles } from "../../src/converter.ts";

export class NodeTempFiles implements TempFiles {
  /** Every folder create() made, in order. */
  readonly created: string[] = [];
  private readonly root: string;

  constructor(root: string = tmpdir()) {
    this.root = root;
  }

  async create(): Promise<TempDir> {
    const dir = await mkdtemp(path.join(this.root, "pdf2md-"));
    this.created.push(dir);
    return {
      absPath: (name) => path.join(dir, name),
      read: (name) => readFile(path.join(dir, name), "utf8"),
      remove: () => rm(dir, { recursive: true, force: true }),
    };
  }
}
