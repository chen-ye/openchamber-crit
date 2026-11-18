# Crit for OpenChamber

Inline plan, diff, file, and session review integration for [Crit](https://github.com/tomasz-tomczyk/crit) in OpenChamber (`@openchamber/sdk` API v1, `openchamber >= 2.7.1`).

## Prerequisites

- **OpenChamber** `>= 2.7.1`
- **`crit` CLI** installed and available on `PATH` (for starting/resuming daemons, inspecting status, commenting, and syncing PR/MR threads)
- **`git`** available on `PATH` (for VCS status and PR/MR pull/push actions)
- **Bun** (for building, checking, typechecking, and running tests locally)

## Extension Surfaces

The extension manifest in `package.json` declares the following OpenChamber contributions:

- **Host Service (`service/main.ts` -> `service/main.js`)**
  - Runs on the host (`runtime: "host"`, `keepRunning: true`) with `exec` permissions for `crit` and `git`.
  - Watches `~/.crit/reviews` and `~/.crit/sessions` (plus periodic reconciliation) to keep OpenChamber instructions and sidebar/branch **marks** up to date (`contributes.instructions`, `contributes.marks`).
  - Exposes `/health`, `/status`, `/mentions/search`, `/mentions/resolve`, `/state`, and `/action/*` endpoints (`prefs`, `review-file`, `comment`, `resume`, `stop`, `pull`, `push`, `start`).
- **Status Section (`GET/POST /status`)**
  - Displays active branch, round, daemon port chip, open/resolved comment counts, top unresolved comment previews, network exposure toggle (`CRIT_ALLOW_UNAUTHENTICATED_NETWORK=1`), and controls (`Start`/`Stop`, `Clear`, `Refresh`, `Pull PR/MR`).
- **Panel & Diff Dialog (`panel/index.html`, `panel/main.ts`)**
  - **Comments tab**: Browse open/resolved comments for the current project, inspect quotes/replies, reply in Crit, and attach single or all open comments to chat.
  - **Add tab**: Create general, file-level, or line/range comments via `crit comment`.
  - **Reviews tab**: Toggle unauthenticated network exposure and resume or open stored Crit review sessions across projects (`crit resume --list`).
  - **Diff comment dialog** (`attach: "dialog"`): Triggered from the `comment-diff` action on diff lines to add inline Crit comments directly from OpenChamber diffs.
- **Background Runner (`background/index.html`, `background/main.ts`)**
  - Handles background actions without opening the panel:
    - `review-file` (`where: "file"`): Starts `crit --no-open <path>` (or `crit preview --no-open <path>` for `.html`/`.htm` files) and opens/toasts the resulting URL.
    - `generate-story` (`where: "session"`, `capabilities: ["prompt"]`): Sends or composes a `$crit-story` prompt in the active chat session.
- **Mentions (`contributes.mentions`)**
  - Searches active project comments and stored Crit reviews (`/mentions/search`) and resolves selected mentions into Markdown context for chat (`/mentions/resolve`).

## Development

```bash
bun install
bun run build
bun run typecheck
bun run check
bun test
```

## Project Layout

- `package.json` — Extension manifest (`openchamber`) and Bun scripts
- `service/main.ts` — Host HTTP service, mark/instruction sync, and Crit action handlers
- `src/crit-cli.ts` — Crit CLI wrappers, `review.json` / `resume --list` parsers, status/mention/mark formatters
- `src/prompts.ts` — `$crit-story` prompt builder
- `src/types.ts` — Shared TypeScript types for Crit CLI and extension state
- `panel/` — Sidebar panel and diff-comment dialog UI
- `background/` — Background action handler (`review-file`, `generate-story`)
- `test/crit.test.ts` — Unit and service handler tests
