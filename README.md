# PDF to Markdown

An [Obsidian](https://obsidian.md) plugin that turns PDFs into Markdown notes. Drop a PDF into your vault and the plugin:

1. converts it to Markdown with [PyMuPDF](https://pymupdf.readthedocs.io/) (`pymupdf4llm`), run through [uv](https://docs.astral.sh/uv/),
2. files the PDF into your resources folder (`Resources` by default),
3. creates a note where you dropped the PDF, with a `source` property and a link back to the PDF. Drop it on a folder and the note goes in that folder; drop it onto a note and the new note goes next to that note.

The converter is a single Python script, `pdf2md.py`. You can also run it on its own, outside Obsidian.

## Requirements

- Obsidian **desktop** 1.8.7 or later (macOS, Windows or Linux). The plugin does not run on mobile.
- **uv**, installed from <https://docs.astral.sh/uv/getting-started/installation/>. uv installs a suitable Python and the converter's dependencies itself, so you don't need to install Python yourself.

### What this plugin does on your machine

- **Desktop only.** The plugin uses Node.js APIs to start processes, so it is marked `isDesktopOnly` and does not load on mobile.
- **Needs uv, which you install yourself.** The plugin never installs or updates uv.
- **Runs an external process.** Each conversion, and **Check setup**, starts `uv run … pdf2md.py`, which runs Python outside Obsidian's sandbox. The plugin passes arguments as an argv array, never through a shell. When **uv path** is blank, the plugin looks for uv in the usual install folders and, if it is not there, runs your login shell once (`$SHELL -lc "command -v uv"`) to find it.
- **Network use, by uv only.** The plugin itself makes no network requests. The first conversion, or **Check setup**, makes uv download PyMuPDF and its dependencies (about 90 MB) from the Python Package Index (pypi.org and files.pythonhosted.org) into uv's cache. They are needed because PyMuPDF does the conversion. **Enable OCR** adds `rapidocr_onnxruntime` and its dependencies, and **Extra packages** adds whatever you list. If your computer has no Python 3.11 or later, uv also downloads a Python build from GitHub ([python-build-standalone](https://github.com/astral-sh/python-build-standalone)). `pdf2md.py` sets an `exclude-newer` date, so a release of the plugin always resolves the same package versions; they change only when a new plugin release moves that date. Once the packages are cached, conversions work offline.
- **Keeps your PDFs local.** PDFs are converted on your machine and are never uploaded. There is no telemetry, and no account is needed.
- **Files outside your vault.** The plugin runs uv from where you installed it, uv keeps its packages and Python in its own cache folder, and each conversion uses a temporary folder in your system's temp directory, which is deleted afterwards. **Script path**, if you set it, can point to a script anywhere on disk.
- **Writes `pdf2md.py` into its plugin folder.** The community installer only downloads `main.js` and `manifest.json`, so the script is bundled inside `main.js` (it is the `pdf2md.py` in this repository at the release's tag). On load, the plugin writes it to `<vault>/<config folder>/plugins/pdf-to-markdown/pdf2md.py` if that file is missing or differs from the bundled copy. Nothing is downloaded to do this.
- **Changes files in your vault** only as described under [How it behaves](#how-it-behaves): it moves or copies PDFs into the resources folder, creates notes and, if you turn it on, image folders. It never overwrites a file.

## Install the plugin

### From the community directory

Once the plugin is listed, open **Settings → Community plugins → Browse**, search for **PDF to Markdown**, install it and enable it. Then open its settings and click **Check setup**.

### From a release (manual)

1. Download `main.js` and `manifest.json` from the latest release.
2. Copy them to `<your vault>/.obsidian/plugins/pdf-to-markdown/`.
3. In Obsidian, open **Settings → Community plugins** and enable **PDF to Markdown**.
4. Open the plugin's settings and click **Check setup**. This downloads the Python dependencies once and shows the converter version.

### From source

```sh
git clone https://github.com/thegoldenmule/obsidian-pdf-to-markdown.git
cd obsidian-pdf-to-markdown
npm install
npm run install-plugin -- "/path/to/your vault"
```

`install-plugin` builds the plugin and copies `main.js`, `manifest.json` and `pdf2md.py` into `<vault>/.obsidian/plugins/pdf-to-markdown/`. Use `--config-dir` if your vault uses a config folder other than `.obsidian`. It doesn't enable the plugin for you; enable it under **Settings → Community plugins**.

## Using it

- **Automatically:** add a PDF to the vault by dragging it in, saving it from another app, or syncing it. The plugin waits until the file stops growing, then converts it.
- **One PDF:** right-click it and choose **Convert to Markdown**, or open it and run the **PDF to Markdown: Convert current PDF** command.
- **Several PDFs:** select them in the file explorer, right-click, and choose **Convert N PDFs to Markdown**.
- **Everything:** run **PDF to Markdown: Convert all PDFs without a note…**. It counts the PDFs that have no note, outside excluded folders, and asks before it starts.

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
| uv path | blank (autodetect) | Path to `uv`. Leave blank to look in `/opt/homebrew/bin`, `~/.local/bin`, `/usr/local/bin`, `~/.cargo/bin`, `/usr/bin` (on Windows, `%USERPROFILE%\.local\bin` and `%USERPROFILE%\.cargo\bin`), and then ask your login shell. **Detect** shows what was found. |
| Script path | blank (bundled) | Use a different `pdf2md.py`. |
| Enable OCR | off | Recognise text in scanned PDFs by adding `--with rapidocr_onnxruntime`. This is a larger download, and conversion is slower. |
| Extra packages | blank | Comma-separated packages passed to `uv run --with`. |
| Timeout (seconds) | 600 | Stop a conversion that takes longer than this. |
| Check setup | | Runs `pdf2md.py --version` through uv, which installs the dependencies if needed. |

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

- **"uv not found — set path in settings".** Obsidian started from the Dock or Start menu doesn't see your shell's `PATH`. Run `which uv` (or `where uv` on Windows) in a terminal and paste the result into **uv path**.
- **"uv failed to run the converter: …".** uv itself failed, usually because the network was unavailable during the first download or a package couldn't be resolved. Click **Check setup** to retry and see the error.
- **"no text layer, likely scanned; enable OCR in settings".** The PDF is an image of text. Turn on **Enable OCR** and convert it again from the file menu.
- **"PDF is password-protected".** The plugin doesn't ask for passwords. Run the script with `--password`, or remove the password first.
- **"timed out after 600 s".** Raise **Timeout**. Very large PDFs and OCR take longer.
- **The first conversion is slow.** It is downloading dependencies. Run **Check setup** once beforehand.
- **Anything else.** Open the developer console (Ctrl/Cmd+Shift+I) and look for `PDF to Markdown` messages, which include the converter's stderr. Turn on **Verbose** in the console's log levels to see diagnostic messages too.

## Licensing

This repository is MIT-licensed (see [LICENSE](LICENSE)).

PyMuPDF and pymupdf4llm are licensed under **AGPL-3.0**, or under a commercial licence from Artifex. They are not included in this repository or in the plugin. uv downloads them from PyPI onto your machine when the script first runs, and the script runs them as a separate process. If you redistribute PyMuPDF, or build a service on it, check that its licence terms fit your use.

## Development

```sh
npm install
npm run dev          # esbuild watch build → main.js (an empty placeholder script if pdf2md.py is missing)
npm run build        # typecheck + production build; fails if pdf2md.py is missing
npm run typecheck
npm test             # node --test on test/*.test.ts (Node 22.18+ runs TypeScript directly)
PDF2MD_E2E=1 npm test   # also runs the real script through uv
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
- `src/converter.ts` and `src/uv.ts` run processes and import nothing from Obsidian. They are tested against `test/fixtures/fake-uv.mjs`.
- `src/pipeline.ts`, `src/main.ts`, `src/settings.ts` and `src/modals.ts` are the Obsidian side.
- `esbuild.config.mjs` inlines `pdf2md.py` into `main.js` through a `virtual:pdf2md` import, because the community installer only downloads `main.js`, `manifest.json` and `styles.css`.
