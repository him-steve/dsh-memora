# dsh-memora

Layered memory for DSH: a few Markdown files in the workspace, about 1.4 KB injected per turn, everything else retrieved on demand.

[中文](README.md) | English

[![release](https://img.shields.io/github/v/release/him-steve/dsh-memora?label=release)](https://github.com/him-steve/dsh-memora/releases)
[![license](https://img.shields.io/github/license/him-steve/dsh-memora?label=license)](LICENSE)
[![DSH](https://img.shields.io/badge/DSH-0.2.x-4d6bfe)](https://github.com/deepseek-ai)

## Install

Plugin:

```
dsh plugin --profile web add github:him-steve/dsh-memora
dsh web
```

Or ask the AI inside DSH to install `github:him-steve/dsh-memora`, or search `dsh-memora` in the plugin market.

Plain-file edition (no plugin): download [`dsh-memora-v0.1.0-plain.zip`](https://github.com/him-steve/dsh-memora/releases/download/v0.1.0/dsh-memora-v0.1.0-plain.zip) and send the archive to an AI with:

> Follow the "AI auto-install protocol" in `README.md` and install this memory into the current workspace.

The agent extracts the archive, copies `memory/`, mounts the rule file (`AGENTS.md` > `CLAUDE.md` > `.cursorrules` > `.windsurfrules`), reads `L1_CORE_MEMORY.md` and reports the path. Works with any file-capable AI tool; only DSH has been tested by the author.

![Memory tab](docs/panel-preview.png)

## What it fixes

Open a new conversation and the model does not remember the last one: the same background is explained again, settled decisions are recommended again.

LLMs carry no cross-session state. Writing conclusions to files and injecting only the smallest necessary slice each turn is the whole of this plugin.

## Structure

| Layer | File | Enters context | Content |
| --- | --- | --- | --- |
| L1 resident | `memory/L1_CORE_MEMORY.md` | Every turn, 1800-byte cap | Retrieval order, write timing, identity, hard limits |
| L2 knowledge | `memory/L2_KNOWLEDGE.md` | On retrieval | Devices, addresses, paths, account rules, decisions |
| L3 archive | `memory/L3_ARCHIVE_MEMORY.md` | On retrieval | Events, past mistakes, reasons |
| L3_RAW | `memory/L3_RAW/` | Never | Raw conversation text, append-only |
| L0 scratchpad | `memory/L0_RECENT.md` | Last two weeks | Same-day items |

`AGENTS.md` is the file the model actually reads every turn. L1 changes are mirrored into it via `memory_admin({action:"build"})`.

### Synonym hooks

`memory/recall_map.json` groups terms that mean the same thing. A hit on any member retrieves the whole group: asking "pve" reaches an entry that only says `192.0.2.20`.

### Global layer

`$DSH_HOME/memory/L1_CORE_MEMORY.md` → `$DSH_HOME/AGENTS.md`, applies across workspaces, L1 only. The workspace layer takes precedence.

## Usage

| Phrase | Action |
| --- | --- |
| remember: … | Appends to the buffer, no context cost |
| look up … | Searches L2/L3 after synonym expansion |
| tidy up / tidy memory | Distils buffer and unprocessed raw text into L2/L3 |
| full scan | Imports past sessions into `L3_RAW`, then distils in batches |
| import my previous memory | Reads existing AGENTS.md / CLAUDE.md and maps it into layers |
| pack | Exports a single Markdown memory pack |

Continuing work in a new window: start with "check the records first"; before closing a long conversation, write progress to L0.

## First run

After the first `memory_init` there are two cases:

- Three or more sessions older than 24 hours on the machine: a scan notice appears at the top of `AGENTS.md` and stays until the scan finishes; snapshot, self-check and timer scripts are then created automatically.
- New workspace: the scan is skipped and snapshot, self-check and timer scripts are created immediately.

After an interruption, `memory_admin({action:"onboarding-status"})` reports the remaining steps; resume from there.

## Six tools

| Tool | Purpose |
| --- | --- |
| `memory_status` | Layer sizes, L1 budget, buffer count, last tidy-up |
| `memory_append` | Writes one line to the buffer |
| `memory_recall` | Keyword search over L2/L3/L3_RAW |
| `memory_triage` | Previews what is pending |
| `memory_triage_commit` | Commits distilled results into L2/L3 |
| `memory_admin` | Remaining actions: `init` `build` `archive` `export` `import` `restore` `onboarding-*` |

Twelve separately registered tools cost 8,872 bytes of schema per turn; the six merged tools cost 6,353 bytes (about 1.6–1.9K tokens). The difference is fixed per-turn overhead.

## Where the data lives

Everything is under `<workspace>/memory/`: plain Markdown, no database, no external service, no network calls.

- `memory_backups/<timestamp>/`: full snapshot, restorable via `memory_restore`
- `memory_backups/memora-pack-*.md`: memory pack, importable via `memory_import`, also usable with another memory system
- `memory/scripts/`: copies of `mem.mjs` and `archive.mjs`, runnable without the plugin

Uninstalling the plugin keeps the files; only deleting the workspace removes them.

## Command line

Usable without the plugin:

```
node memory/scripts/mem.mjs status --root <workspace>
node memory/scripts/mem.mjs init --root <workspace>
node memory/scripts/mem.mjs archive --root <workspace>
node memory/scripts/mem.mjs triage --root <workspace>
node memory/scripts/mem.mjs build --root <workspace>
```

## Memory tab

The "Memory" tab at the top of a conversation shows layer sizes, the L1 budget bar, buffer count, days since the last tidy-up, full layer contents, a manual and a pack button.

## Optional automation

Off by default. `memory_admin({action:"onboarding-setup"})` generates `tick.cmd`, `tick.sh` and `tick.vbs`; it does not register a scheduled task.

Silent scheduling on Windows (registration left to the user):

```
schtasks /create /tn dsh-memora-export /sc hourly /mo 4 /tr "wscript.exe \"<workspace>\memory\scripts\tick.vbs\""
```

`tick.vbs` launches with window style 0, so no console window flashes.

## Measured

Machine: Windows 11, DSH 0.2.x, DeepSeek-V4.1-Flash.

- After warm-up: 137–290 input tokens per turn, 98.7–99.4% cache hit
- Whole session: 95.6% (first two turns are cold)
- Baseline without the plugin: 96 sessions, 99.0% hit
- 206 regression assertions, 90 destructive-test cases

## What it does not do

- No semantic retrieval: keywords and synonyms, no vectors, no embeddings
- No automatic relevance judgement: selection happens during a tidy-up turn
- No reading of other workspaces unless `all: true` is explicit
- No rewriting of the user's hand-written `memory/*.md` structure
- Raw history may become unparsable if the session storage format changes

## Privacy

Reads only this workspace's `memory/` and session files; no network, no uploads, no external APIs. Archiving scans the current workspace by default; cross-workspace scanning must be enabled explicitly.

## License

MIT. Author: 巴鲁斯 ([github.com/him-steve](https://github.com/him-steve))
