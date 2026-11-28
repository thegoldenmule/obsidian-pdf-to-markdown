#!/usr/bin/env node
// Copies the built plugin into a vault: node scripts/install-plugin.mjs <vaultPath> [--config-dir .obsidian]
import { copyFile, mkdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(await readFile(path.join(root, "manifest.json"), "utf8"));

function usage(message) {
  if (message) console.error(`error: ${message}`);
  console.error("usage: node scripts/install-plugin.mjs <vaultPath> [--config-dir .obsidian]");
  process.exit(2);
}

const args = process.argv.slice(2);
let vault;
let configDir = ".obsidian";
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--config-dir") configDir = args[++i] ?? usage("--config-dir needs a value");
  else if (args[i] === "-h" || args[i] === "--help") usage();
  else if (vault === undefined) vault = args[i];
  else usage(`unexpected argument ${args[i]}`);
}
if (!vault) usage("vault path is required");

const isDir = (p) => stat(p).then((s) => s.isDirectory(), () => false);
const isFile = (p) => stat(p).then((s) => s.isFile(), () => false);

const configPath = path.resolve(vault, configDir);
if (!(await isDir(configPath))) {
  usage(`${configPath} does not exist; is ${path.resolve(vault)} an Obsidian vault?`);
}

const target = path.join(configPath, "plugins", manifest.id);
await mkdir(target, { recursive: true });

for (const name of ["main.js", "manifest.json", "styles.css", "pdf2md.py"]) {
  const source = path.join(root, name);
  if (!(await isFile(source))) {
    if (name === "main.js" || name === "manifest.json") usage(`${name} not found; run npm run build first`);
    continue;
  }
  await copyFile(source, path.join(target, name));
  console.log(`copied ${name}`);
}

console.log(`Installed to ${target}`);
console.log(`Enable '${manifest.name}' in Settings → Community plugins.`);
