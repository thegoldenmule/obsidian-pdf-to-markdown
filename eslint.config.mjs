// ESLint flat config using Obsidian's official plugin, the same rules the community directory's scanner runs.
import { defineConfig, globalIgnores } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";

export default defineConfig([
  // Build output and Node build scripts are not plugin code.
  globalIgnores(["node_modules", "dist", "main.js", "esbuild.config.mjs", "version-bump.mjs", "scripts", "**/__pycache__"]),
  ...obsidianmd.configs.recommended,
  {
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: ["eslint.config.*", "test/fixtures/*.mjs"],
        },
      },
    },
  },
  {
    // node:test tracks top-level test() calls itself, so their promises are not floating.
    files: ["test/**/*.ts"],
    rules: {
      "@typescript-eslint/no-floating-promises": "off",
    },
  },
  {
    // The scanner leaves sentence case off; we check it anyway, since UI text should follow it.
    files: ["src/**/*.ts"],
    rules: {
      "obsidianmd/ui/sentence-case": ["warn", { brands: ["PyMuPDF", "Python", "Markdown", "PDF", "uv"] }],
    },
  },
]);
