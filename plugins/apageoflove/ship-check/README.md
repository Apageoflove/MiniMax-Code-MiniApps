# Ship Check (`ship-check`)

English | [简体中文](README.zh-CN.md)

![Preview](docs/preview.png)

A read-only pre-submission check for MiniApp plugin authors: point it at the plugin directory you are
about to submit and it reports the delivery problems maintainers keep catching in review — conflict
markers, version mismatches, changelog placement, forbidden files, duplicate icons, catalog gaps,
test presence and git state — with a file-and-line evidence trail and a copyable fix for each one.

It does **not** decide whether a PR can be merged, and it certainly does not decide whether a Mini
App can be listed. Merging is up to the maintainer review and the repository validator; listing is
up to the official marketplace review. Ship Check only moves "asked to change after submitting" a
little earlier.

## 1.0.0 First release

- First release: read-only check panel covering the repository validator, conflict markers,
  versions, README changelog placement, forbidden files, icon, catalog, package tests and git
  state.
- Findings come in red/yellow/info levels, and every red/yellow finding carries evidence, a reason
  and a copyable fix.

## What it checks

Where the repository has an explicit rule (SemVer, icon path, catalog entry shape), Ship Check uses
that same rule rather than inventing a looser one.

- **Repository validator** — runs the repository's own `node scripts/validate.mjs <plugin dir>`
  from the repository root. Errors are red, warnings are yellow. By default it runs the fast
  single-package mode; ticking "also run repository-wide validation" runs the no-argument full mode,
  which additionally covers repository-level checks (duplicate plugin names, catalog entry shape).
- **Conflict markers** — scans text files (including extensionless files and CRLF line endings) for
  `<<<<<<<` / `>>>>>>>` / `=======`. A lone seven-equals line is treated as a Markdown setext
  underline, and files over 8 MiB are listed as skipped rather than scanned.
- **Versions** — SemVer is checked on `.minimax-plugin/plugin.json` only, which is what the
  repository requires. A version written into `package.json` or `miniapp/miniapp.json` that differs
  from the manifest is a yellow convention note, not a blocker.
- **README** — the two required headings (`## Tested environment`, `## Data & access`) and the
  changelog placement rule: a new version section must sit next to the newest existing version
  section (ascending and descending orders are both supported; direction is inferred from the
  existing sections).
- **Forbidden files** — tracked `node_modules/`, `.mimosa/`, `.v2c/`, `.video_agent/` are red;
  untracked local junk with the same names is a yellow reminder not to commit it.
- **Icon** — must be a package-relative png/jpg/webp path (a path that escapes the package is red
  and is never read); byte-identical to `examples/hello-miniapp/icon.png` is yellow.
- **catalog.json** — checked field by field against the repository's catalog rule: en and zh-CN
  each need non-empty single-line `title`, `description` and `credit`; unknown fields are rejected;
  `legacyOrder` must be a positive integer.
- **exampleQueries** — an empty list is yellow.
- **Package tests** — whether `tests/*.test.mjs` exists.
- **Package shape** (fallback when the target is not inside the MiniApps repository, so the
  validator cannot run): `mcode.miniApp` and `runtime.entry` must point at existing files; no single
  file over 16 MiB.
- **Git state** — current branch, merge commits on the branch (maintainers ask for rebase, not the
  Update branch button), how far ahead/behind local `origin/main`, changed files relative to
  `origin/main`, and changes that fall outside the plugin directory. When git is unavailable the
  group is skipped with a visible note instead of disappearing silently.

Verdicts come in three levels: red = a repository rule or maintainer-stated requirement, do not
submit; yellow = a maintainer convention the validator does not enforce but reviewers usually ask
about; info = an environment fact. The score at the top (`red −15`, `yellow −5`, clamped 0–100) is a
convenience, not an official rating.

## Page

- Progress is streamed step by step through six stages.
- Findings are grouped into validator / manifest & versions / README / files & tests / git state.
- Filter by red/yellow/info, search across findings, show only blockers, expand all evidence.
- Every red/yellow finding carries a "why" and a "fix" with a one-click copy button.
- Shows the score delta against the previous run of the same directory.
- Export the report as Markdown; dark and light themes; keyboard shortcuts are listed on the page.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `ship-check/` (`~/.minimax/plugins/ship-check/` by default). Restart MiniMax Code and
open the app, or ask the Agent to open it by name.

Uses only the base Mini App contract: no `permissions`, `engines`, `agents`, `fileHandlers` or other
version-gated feature is declared, and the Node entry uses only Node built-ins (`node:fs`,
`node:child_process`, `node:http`).

## Use

1. Open the Ship Check page in MiniMax Code.
2. Enter the absolute path of the plugin directory, e.g.
   `…/MiniMax-Code-MiniApps/plugins/<your-author-name>/<your-plugin-id>`, or click "Check this
   plugin" to check Ship Check itself.
3. Click "Run check", fix the red items, then re-run. You can also open
   `/dashboard?path=<dir>&run=1` to start immediately.

## Tested environment

- Node.js 22: 28 unit tests pass, covering conflict markers (including CRLF and lone underlines),
  version rules, changelog direction, icon path traversal, catalog fields, a git repo without the
  validator, read-only guarantees (asserts `.git/index` is not rewritten), HTTP endpoints and the
  start/dispose lifecycle.
- Rendered and verified with Playwright + Chromium: dark/light themes, filters, search, modal,
  keyboard shortcuts on the empty state, double-click protection; no console errors.
- **Not verified in the real MiniMax Code Host.** The page and API follow the published 3.1.x
  plugin contract shape (`start(context)` process runtime), but the page has not been opened inside
  the desktop app.

## Data & access

- **Files read**: read-only access to files inside the plugin directory you enter. When a MiniApps
  repository root is found above it, Ship Check reads that repository's git metadata and runs the
  repository's own `scripts/validate.mjs` as a child process with argv (no shell). That means it
  executes a script supplied by the target repository — only run it on repositories you trust.
- **Files written**: nothing in the target directory. Checks are read-only; fixes are left to you
  (red/yellow findings show the file and line). Git status is read with `--no-optional-locks`, so
  git does not refresh `.git/index`.
- **Network**: none.
- **Processes**: runs `git` and, when inside the repository, `node scripts/validate.mjs`.
- **Agent turns / conversations / tools / device / Host navigation**: none used. The manifest
  declares no permissions.
- **State**: stored in browser `localStorage` only — recent paths (up to 6), last scores (up to 20
  directories) and theme (`ship-check-history`, `ship-check-last`, `ship-check-theme`).

## Development

- Run tests from the plugin directory: `node --test "tests/*.test.mjs"` (no dependencies).
- Check logic lives in `miniapp/node/checks.mjs`; HTTP server in `miniapp/node/server.mjs`
  (`/api/check` returns JSON, `/api/check/stream` returns an NDJSON progress stream); page in
  `miniapp/client/`.

## License

[MIT](./LICENSE)
