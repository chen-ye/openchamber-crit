# Crit extension for OpenChamber

Connects [Crit](https://github.com/tomasz-tomczyk/crit) to OpenChamber for reviewing plans, files, HTML previews, and diffs with live Work Status controls, `@Crit` mentions, sidebar branch marks, and session instructions.

## Setup

### Prerequisites

- **OpenChamber** `>= 2.7.1`
- **`crit` CLI** installed on your `PATH` (for starting and resuming review daemons, commenting, and syncing PR/MR threads)
- **`git`** installed on your `PATH` (for repository status and PR/MR pull)

### Enable in OpenChamber

1. Open **Settings → Extensions** in OpenChamber.
2. Add or enable **Crit** and approve its permissions to run `crit` and `git`.

### Optional network exposure

If `~/.crit.config.json` sets `host` or `public_url` without authentication, enable **Allow unauthenticated network** in the **Crit** panel (**Reviews** tab) or the **Work Status** section. This passes `CRIT_ALLOW_UNAUTHENTICATED_NETWORK=1` when starting or resuming Crit.

## Using Crit in OpenChamber

### Crit panel

The **Crit** panel manages reviews for the active project and across stored Crit sessions:

- **Header**: Shows the current branch, project path, and status badge (`Round N · Live`, `Round N`, or `Idle`), along with **Start Review** (or **Open UI** and **Stop** when running), **Generate Story**, and **Refresh**.
- **Comments tab**: Browse open comments (or toggle **Show resolved**), click **Attach `<N>` open** to attach every unresolved comment to chat, or select a comment to inspect its location, quoted snippet, body, and replies, **Attach to Chat**, or write and click **Send Reply**.
- **Add tab**: Create a general review comment, file comment, or line/range comment (`42` or `42-48`) with **Add Comment**.
- **Reviews tab**: Toggle **Allow unauthenticated network** and inspect stored Crit reviews across projects (`crit resume --list`), with **Open UI** for running reviews or **Resume** for stopped ones.

### File, diff, and session actions

- **Files (`Review in Crit`)**: Starts `crit --no-open <path>` (or `crit preview --no-open <path>` for `.html` and `.htm` files) and opens or copies the resulting review URL.
- **Diff lines (`Comment in Crit`)**: Opens a **Comment in Crit** dialog showing `Base` or `Head` and `<path>:<lines>` so you can submit an inline comment directly from an OpenChamber diff.
- **Sessions (`Generate Crit story`)**: Sends (or places into the composer if the session is busy) a `$crit-story` prompt to generate and open a Crit story for the current changes.

### Work Status panel

The **Crit** section in Work Status shows live state for the active project:

- **Branch / Daemon row**: Active branch, `Round N` or `Idle` badge, clickable port chip (`:<port>`) to open the Crit UI, and **Start** or **Stop**.
- **Comments row**: Open and resolved counts with a **Clear** button (prompts for confirmation before clearing comments).
- **Open comment previews**: Up to 5 unresolved comments with location and snippet (and a note when more are open).
- **Network exposure row**: Shows `Loopback only` or `Allowed (unauthenticated)` with the **Allow unauthenticated network** switch.
- **Controls**: **Refresh** and (in Git repositories) **Pull PR/MR**.

### `@Crit` mentions

Type `@` in the chat composer and choose **Crit** to search and attach review context:

- **All unresolved Crit comments** for the active branch
- **Individual open comments** from the active review
- **Stored Crit reviews** across projects (up to 20 results total)

### Sidebar marks and session instructions

- **Marks**: Watches `~/.crit/reviews/` and `~/.crit/sessions/` (and reconciles every 20 seconds) to show branch badges for open Crit comment counts and running Crit daemons.
- **Session instructions**: When the active project has unresolved Crit comments, adds a short summary of the branch, round, and open comment count along with `crit comments --json` and `crit comment --reply-to <id>` usage guidance.

### How the pieces fit together

```text
  Crit panel / File & Diff actions / Work Status
        │  Start, Stop, Comment, Reply, Pull PR/MR, Clear
        ▼
    crit CLI  ◀──▶  ~/.crit/reviews/ & ~/.crit/sessions/
                            │
        ┌───────────────────┼───────────────────┐
        ▼                   ▼                   ▼
  @Crit mentions     Sidebar marks     Session instructions
  (@ menu)           (branch badges)   (open comment count)
```

## Development

```bash
bun run build
bun run check
bun run typecheck
bun test
```
