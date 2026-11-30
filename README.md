# PDF to Markdown

An [Obsidian](https://obsidian.md) plugin that turns PDFs into Markdown notes. Drop a PDF into your vault and the plugin:

1. converts it to Markdown with [PyMuPDF](https://pymupdf.readthedocs.io/) (`pymupdf4llm`), run through [uv](https://docs.astral.sh/uv/),
2. files the PDF into your resources folder (`Resources` by default),
3. creates a note where you dropped the PDF, with a `source` property and a link back to the PDF. Drop it on a folder and the note goes in that folder; drop it onto a note and the new note goes next to that note.

The converter is a single Python script, `pdf2md.py`. You can also run it on its own, outside Obsidian.

## Requirements

- Obsidian **desktop** 1.8.7 or later (macOS, Windows or Linux). The plugin does not run on mobile.
- **uv**, installed from <https://docs.astral.sh/uv/getting-started/installation/>. When you click **Check setup**, uv downloads the converter's dependencies and, if needed, a suitable Python, so you don't need to install Python yourself.

### What this plugin does on your machine

- **Desktop only.** The plugin uses Node.js's `child_process` to start uv, so it is marked `isDesktopOnly` and does not load on mobile.
- **Needs uv, which you install yourself.** The plugin never installs or updates uv.
- **Runs uv and Python with `child_process.execFile`, never through a shell.** The converter is PyMuPDF, a Python library, and there is no way to run Python inside Obsidian, so each conversion, and **Check setup**, starts `uv run … pdf2md.py` as a separate process, and that Python runs outside Obsidian's sandbox. The plugin starts it with Node.js's `child_process.execFile`, passing the PDF's path and every other argument as an argv array; it never starts a shell (no `exec`, no `shell: true`, no login shell), so file names cannot be interpreted as commands. The only other process it starts is `uv --version`, to find uv: when **uv path** is blank, it tries the usual install folders one by one (`/opt/homebrew/bin/uv`, `~/.local/bin/uv`, `/usr/local/bin/uv`, `~/.cargo/bin/uv`, `/usr/bin/uv`; on Windows `%USERPROFILE%\.local\bin\uv.exe` and `%USERPROFILE%\.cargo\bin\uv.exe`) and uses the first that answers within 3 seconds. It does not search your `PATH` or ask your shell; if uv is somewhere else, enter its path under **uv path**.
- **No direct file-system access.** The plugin does not use Node.js's `fs` module. It reads and writes files only through Obsidian's vault API (`app.vault`, `app.fileManager` and `app.vault.adapter`).
- **Downloads only when you click Check setup.** The plugin itself makes no network requests, and it never lets uv download anything on its own. Conversions (automatic, from the menu, or in bulk) run `uv run --offline --no-python-downloads` with `UV_OFFLINE=1` and `UV_PYTHON_DOWNLOADS=never`, so they only use what is already in uv's cache; if something is missing they stop with "Dependencies aren't installed yet" and leave the PDF alone. The one command that downloads is the button under **Settings → PDF to Markdown → Check setup**: it runs the same `uv run … pdf2md.py --version` without the offline flags, and uv downloads into its cache:
  - PyMuPDF and its dependencies, about 100 MB (95–115 MB depending on platform), from the Python Package Index (pypi.org and files.pythonhosted.org). They are needed because PyMuPDF does the conversion.
  - With **Enable OCR** on, `rapidocr_onnxruntime` and its dependencies, up to about 100 MB more (mostly opencv-python).
  - Whatever you list under **Extra packages**.
  - If uv finds no Python 3.11 or later on your computer, a Python build from GitHub ([python-build-standalone](https://github.com/astral-sh/python-build-standalone)).

  `pdf2md.py` sets an `exclude-newer` date, so a release of the plugin always resolves the same package versions; they change only when a new plugin release moves that date, and then only after you click **Check setup** again.
- **Keeps your PDFs local.** PDFs are converted on your machine and are never uploaded. There is no telemetry, and no account is needed.
- **Temporary files stay in the plugin folder.** The converter writes its output (`out.md`, `meta.json`) into a folder of its own for each conversion, `<vault>/<config folder>/plugins/pdf-to-markdown/.tmp/<random>/`, which the plugin creates, reads and deletes through the vault adapter. If Obsidian quits during a conversion, the leftover `.tmp` folder is deleted the next time the plugin loads.
- **Files outside your vault.** The plugin runs uv from where you installed it, and uv keeps its packages and Python in its own cache folder. uv runs with your system's temp directory as its working directory, and Python reads the PDF and writes images only at the vault paths the plugin passes it. **Script path**, if you set it, can point to a script anywhere on disk.
- **Lists the vault's files only when you ask it to convert everything.** To tell whether a PDF already has a note, the plugin looks up the notes that link to that PDF in Obsidian's metadata cache (`metadataCache.resolvedLinks`) and checks their `source` property; to pick a free file name, it looks at the target folder only. The one feature that lists every file in the vault (`vault.getFiles()`) is **Convert existing PDFs** (the settings button and the **Convert all PDFs without a note…** command), which needs the list of PDFs; it runs only when you ask for it, never on load or on file events.
- **Writes `pdf2md.py` into its plugin folder.** The community installer only downloads `main.js` and `manifest.json`, so the script is bundled inside `main.js` (it is the `pdf2md.py` in this repository at the release's tag). On load, the plugin writes it to `<vault>/<config folder>/plugins/pdf-to-markdown/pdf2md.py` if that file is missing or differs from the bundled copy. Nothing is downloaded to do this.
- **Changes files in your vault** only as described under [How it behaves](#how-it-behaves): it moves or copies PDFs into the resources folder, creates notes and, if you turn it on, image folders. It never overwrites a file.

## Install the plugin

Installing takes three steps: install the plugin, enable it, then run **Check setup** once. Until you do the last step, conversions don't work, because the plugin never downloads anything by itself. On first load it shows a notice that says so.

Updating from 0.1.0, which downloaded the dependencies on the first conversion: you don't need to do anything, because they are still in uv's cache. You will see the first-load notice once.

### From the community directory

1. Once the plugin is listed, open **Settings → Community plugins → Browse**, search for **PDF to Markdown** and install it.
2. Enable it.
3. Open **Settings → PDF to Markdown** and, under **Check setup**, click **Download dependencies**. uv downloads PyMuPDF and its dependencies (about 100 MB) once, and the setting then shows the converter version.

### From a release (manual)

1. Download `main.js` and `manifest.json` from the latest release, and copy them to `<your vault>/.obsidian/plugins/pdf-to-markdown/`.
2. In Obsidian, open **Settings → Community plugins** and enable **PDF to Markdown**.
3. Open **Settings → PDF to Markdown** and, under **Check setup**, click **Download dependencies**.

### From source

```sh
git clone https://github.com/thegoldenmule/obsidian-pdf-to-markdown.git
cd obsidian-pdf-to-markdown
npm install
npm run install-plugin -- "/path/to/your vault"
```

`install-plugin` builds the plugin and copies `main.js`, `manifest.json` and `pdf2md.py` into `<vault>/.obsidian/plugins/pdf-to-markdown/`. Use `--config-dir` if your vault uses a config folder other than `.obsidian`. It doesn't enable the plugin for you; enable it under **Settings → Community plugins**, then run **Check setup**.

## Using it

- **Automatically:** add a PDF to the vault by dragging it in, saving it from another app, or syncing it. The plugin waits until the file stops growing, then converts it.
- **One PDF:** right-click it and choose **Convert to Markdown**, or open it and run the **PDF to Markdown: Convert current PDF** command.
- **Several PDFs:** select them in the file explorer, right-click, and choose **Convert N PDFs to Markdown**.
- **Everything:** click **Convert existing PDFs…** in the plugin's settings (under **Existing PDFs**), or run **PDF to Markdown: Convert all PDFs without a note…**. It counts the PDFs that have no note, outside excluded folders, and asks before it starts.

Conversions run one at a time. A notice shows progress and the result.

### The note

For `Inbox/Dynamo Paper.pdf` the plugin moves the PDF to `Resources/Dynamo Paper.pdf` and creates `Inbox/Dynamo Paper.md`:

```markdown
---
source: "[[Resources/Dynamo Paper.pdf]]"
pages: 16
converted: 2026-11-28
---

Source: [[Dynamo Paper.pdf]]

## Dynamo: Amazon's Highly Available Key-value Store
…
```

The `Source:` line uses your vault's link format (wikilink or Markdown, shortest or full path). It links to the PDF and does not embed it. If you set tags, a `tags:` list is added to the frontmatter.

## Settings

| Setting | Default | What it does |
|---|---|---|
| Resources folder | `Resources` | Where PDFs are filed. Blank means `Resources`; `/` means the vault root. Created if missing. |
| Convert new PDFs automatically | on | Convert PDFs as they are added. When off, convert from the menu or a command. |
| Keep original PDF | off | Off: move the PDF into the resources folder. On: copy it there and leave the original. |
| Notes folder | blank | Only for PDFs that are already inside the resources folder and that no note embeds or links to: where their notes go. Blank puts the note next to the PDF. |
| Excluded folders | blank | One folder per line, including subfolders. Automatic and bulk conversion ignore PDFs here; converting a single PDF from the menu still works. |
| Sanitize file names | on | In the PDF and note names, replace `# ^ \| \ :` with `-` and `[ ]` with `( )` so links to them work. |
| Open note after converting | when converted from a command or menu | `Never`, `When converted from a command or menu`, or `Always`. |
| Tags | blank | Comma-separated tags for new notes, for example `pdf, reading`. |
| Extract images | off | Save images to `<resources>/<name>-images/` and embed them in the note as `![[…]]`. |
| uv path | blank (autodetect) | Path to `uv`. Leave blank to try `/opt/homebrew/bin`, `~/.local/bin`, `/usr/local/bin`, `~/.cargo/bin`, `/usr/bin` (on Windows, `%USERPROFILE%\.local\bin` and `%USERPROFILE%\.cargo\bin`) in that order. If uv is anywhere else, enter its full path here. **Detect** shows what was found. |
| Script path | blank (bundled) | Use a different `pdf2md.py`. |
| Enable OCR | off | Recognise text in scanned PDFs by adding `--with rapidocr_onnxruntime`. It needs up to about 100 MB more, so run **Check setup** again after turning it on. Conversion is slower. |
| Extra packages | blank | Comma-separated packages passed to `uv run --with`. Run **Check setup** again after changing this. |
| Timeout (seconds) | 600 | Stop a conversion that takes longer than this. |
| Check setup | | **Download dependencies (~100 MB)**, or ~200 MB with OCR: runs `uv run … pdf2md.py --version` with network access, so uv downloads PyMuPDF, the OCR and extra packages you have turned on and, if needed, Python into its cache, then shows the converter version. The only action that downloads anything. Run it once after installing, and again after turning on OCR, changing extra packages, or updating the plugin or uv. |

## How it behaves

- **Moving or copying.** A PDF outside the resources folder is moved there with Obsidian's rename, so links to it, including from other notes, are updated. Before renaming, the plugin waits up to five seconds for open editors that link to the PDF to save, so their links are updated too. Sanitising a PDF's name inside the resources folder works the same way. With **Keep original PDF** on, it is copied instead, and the note links to the copy.
- **Where notes go.** A PDF dropped onto a folder in the file explorer, or copied there from outside Obsidian, is moved to the resources folder, and its note is created in the folder it was dropped into. A PDF that is already in the resources folder isn't moved. Its note goes into the first of these that applies:
  1. the folder of the note that embeds or links to the PDF,
  2. **Notes folder**,
  3. the PDF's own folder.

  Dragging or pasting a PDF into a note usually saves it to your attachment folder. If that is your resources folder, the PDF stays there and the new note is created next to the note you dropped it into. The embed only reaches the note file when the editor saves it, about two seconds later, so the plugin also reads the text of open editors and waits up to five seconds for the link. When several notes link to the PDF, the active note wins, then other open notes, then the most recently modified note. The PDF's own converted notes don't count. Converting from the menu or in bulk uses the same order, so a PDF embedded in a recipe note gets its note next to that recipe. The plugin never edits the note that embeds the PDF.
- **Name collisions.** Existing files are never overwritten. The plugin picks `Name 1.pdf`, `Name 2.pdf`, …. Names that differ only in case or Unicode normalisation count as the same name, as they do on macOS and Windows.
- **Already converted.** A PDF counts as converted when some note's `source` property links to it. Automatic and bulk conversion skip converted PDFs. Converting one from the menu asks whether to open the existing note or convert again.
- **Failures leave the PDF untouched.** If conversion fails, the PDF stays where it is and no note is created. A notice explains why, and the converter's full output goes to the developer console (Ctrl/Cmd+Shift+I).
- **Before Check setup.** Conversions fail with "Dependencies aren't installed yet" and change nothing. Automatic conversion shows that notice at most once per session, so dropping ten PDFs doesn't show ten notices. Converting several PDFs stops at the first one and shows a single summary. The notice has an **Open settings** button that opens the plugin's settings.
- **Partly scanned PDFs** convert normally. Pages with no text layer are listed as a warning in the console.
- **Sync.** If a sync service delivers the PDF and its note together, the existing-note check usually prevents a duplicate. If the note arrives after the PDF has been converted on this device, you may end up with two notes. To avoid this, turn off automatic conversion on all but one device.

## The standalone script

`pdf2md.py` is a self-contained [PEP 723](https://peps.python.org/pep-0723/) script; uv reads its dependency header and installs PyMuPDF on first run.

```sh
uv run pdf2md.py paper.pdf -o paper.md                 # Markdown with YAML frontmatter
uv run pdf2md.py paper.pdf > paper.md                  # or to stdout
uv run pdf2md.py report.pdf -o report.md --images-dir report-images
uv run pdf2md.py big.pdf -o part.md --pages "1-3,5,8-"
uv run --with rapidocr_onnxruntime pdf2md.py scan.pdf -o scan.md --ocr force
./pdf2md.py paper.pdf -o paper.md                      # it is executable (shebang: uv run --script)
```

| Option | Meaning |
|---|---|
| `-o, --output PATH` | Write Markdown here. Without it, or with `-`, output goes to stdout. |
| `--pages SPEC` | 1-based pages, for example `1-3,5,8-`. |
| `--images-dir DIR` | Extract images into `DIR`, which is only created if there are images. |
| `--image-link-prefix STR` | Prefix for image links. Defaults to `DIR` relative to the output file. |
| `--image-link-style {markdown,wikilink}` | Defaults to `markdown`. |
| `--image-format {png,jpg}`, `--image-dpi N` | Format and resolution of extracted images. Defaults to `png` and 150. |
| `--ocr {auto,force,off}` | `auto` (the default) retries with OCR when no text is found and an OCR engine is installed. |
| `--strip-headers-footers` | Drop page headers and footers. |
| `--keep-repeated-lines` | Keep lines that repeat at the top/bottom of most pages (running titles, URLs, page numbers); by default they are removed. |
| `--no-frontmatter` | Don't write the `title / source / pages / converted` frontmatter. |
| `--meta-out PATH` | Write JSON metadata, such as page count, title, images and warnings. |
| `--password PW` | Password for an encrypted PDF. |
| `--allow-empty` | Exit 0 even when no text was extracted. |
| `-q, --quiet` | Don't print progress lines on stderr. |
| `--version` | Print the script and PyMuPDF versions. |

Only Markdown goes to stdout. Messages go to stderr, and a fatal error is a single final line, `pdf2md: error: …`.

| Exit code | Meaning |
|---|---|
| 0 | Success |
| 1 | Internal error (traceback on stderr) |
| 2 | Bad arguments, for example an invalid `--pages` |
| 3 | File missing, not a PDF, or corrupt |
| 4 | Password required or wrong |
| 5 | No extractable text, most likely a scan. Install OCR with `--with rapidocr_onnxruntime` |

## Troubleshooting

- **"uv not found in the usual install folders. If uv is installed somewhere else, enter its full path under Settings → PDF to Markdown → uv path."** The plugin only looks in the folders listed under **uv path** in [Settings](#settings); it doesn't search your `PATH`. Run `which uv` (or `where uv` on Windows) in a terminal and paste the result into **uv path**.
- **"Dependencies aren't installed yet. Open Settings → PDF to Markdown → Check setup."** Conversions run offline and uv's cache doesn't have PyMuPDF (or the version this plugin release needs). Click **Download dependencies** under **Check setup**. This also happens after you update uv, change **Script path**, or clear uv's cache (`uv cache clean`).
- **"OCR packages aren't installed yet" / "Extra packages aren't installed yet".** You turned on **Enable OCR** or changed **Extra packages** after running Check setup. Run it again. If an extra package doesn't exist, Check setup shows uv's error.
- **"uv has no Python 3.11 or later to run the converter yet".** Run **Check setup**; uv downloads a Python build. If you'd rather use your own, install Python 3.11 or later.
- **"uv failed to run the converter: …".** uv itself failed for another reason. Click **Check setup** to see the error; if that works, look for the converter's output in the developer console.
- **Check setup fails.** It needs the network. Check that pypi.org and files.pythonhosted.org are reachable, or that uv's proxy settings (`HTTPS_PROXY`, `UV_INDEX_URL`) are right.
- **"no text layer, likely scanned; enable OCR in settings".** The PDF is an image of text. Turn on **Enable OCR** and convert it again from the file menu.
- **"PDF is password-protected".** The plugin doesn't ask for passwords. Run the script with `--password`, or remove the password first.
- **"timed out after 600 s".** Raise **Timeout**. Very large PDFs and OCR take longer.
- **Anything else.** Open the developer console (Ctrl/Cmd+Shift+I) and look for `PDF to Markdown` messages, which include the converter's stderr. Turn on **Verbose** in the console's log levels to see diagnostic messages too.

## Licensing

This repository is MIT-licensed (see [LICENSE](LICENSE)).

PyMuPDF and pymupdf4llm are licensed under **AGPL-3.0**, or under a commercial licence from Artifex. They are not included in this repository or in the plugin. uv downloads them from PyPI onto your machine when you click **Check setup** (or, for the standalone script, when it first runs), and the script runs them as a separate process. If you redistribute PyMuPDF, or build a service on it, check that its licence terms fit your use.

## Development

```sh
npm install
npm run dev          # esbuild watch build → main.js (an empty placeholder script if pdf2md.py is missing)
npm run build        # typecheck + production build; fails if pdf2md.py is missing
npm run typecheck
npm test             # node --test on test/*.test.ts (Node 22.18+ runs TypeScript directly)
PDF2MD_E2E=1 npm test   # also runs the real script through uv, offline (needs a warm uv cache: run `uv run pdf2md.py --version` once)
npm run test:py      # pytest suite for pdf2md.py
npm run lint         # ESLint with eslint-plugin-obsidianmd, the rules the community directory's review runs
```

### Releasing

```sh
npm version patch    # or minor, major, x.y.z: updates package.json, manifest.json and versions.json, commits, tags x.y.z
git push --follow-tags
```

Pushing the tag runs `.github/workflows/release.yml`, which checks that the tag equals the `version` in `manifest.json`, runs the tests and the production build, and publishes a GitHub release with `main.js` and `manifest.json` attached, plus a build provenance attestation. Tags have no `v` prefix (`.npmrc` sets `tag-version-prefix=""`). Raise `minAppVersion` in `manifest.json` before running `npm version` if the release needs a newer Obsidian.

Layout:

- `src/core/` contains pure logic (paths, note content, uv arguments, exit codes, the copy-finished wait, link parsing and choosing the embedding note), unit-tested without Obsidian.
- `src/converter.ts` and `src/uv.ts` run processes and import nothing from Obsidian, nor `fs`: the converter's temp files go through an injected `TempFiles`. They are tested against `test/fixtures/fake-uv.mjs`, with a node `fs` `TempFiles` that exists only in the tests (`test/helpers/node-temp.ts`).
- `src/pipeline.ts`, `src/main.ts`, `src/settings.ts`, `src/modals.ts` and `src/tempfiles.ts` (the vault-adapter `TempFiles`) are the Obsidian side.
- `src/settings.ts` declares the settings once. Obsidian 1.13 and later render them from `getSettingDefinitions()`, which also makes them findable in settings search; older versions call `display()`, which renders the same definitions.
- `esbuild.config.mjs` inlines `pdf2md.py` into `main.js` through a `virtual:pdf2md` import, because the community installer only downloads `main.js`, `manifest.json` and `styles.css`.
