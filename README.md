# cross-code (`xc`)

[![npm version](https://img.shields.io/npm/v/@anishnavali/cross-code.svg)](https://www.npmjs.com/package/@anishnavali/cross-code)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](package.json)

Switch seamlessly between AI coding CLIs — **pi**, **Codex**, **Antigravity (`agy`)**, **Claude Code (`claude`)**, **OpenCode**, **Gemini CLI (`gemini`)**, and **Aider** — in the same project, transferring the raw conversation transcript so the next agent can take over right where the previous one left off (for example, when you hit a rate limit).

- **100% local & zero-API**: reads each CLI's native local session logs and stores shared context in `.crosscode/` inside your project.
- **Zero wasted turns where supported**: uses silent context injection (`--append-system-prompt` / `--read`) on `pi`, `claude`, and `aider`, and lets you pass your next task directly on `xc switch <agent> "<next task>"` for all other CLIs.
- **Works with existing sessions**: hand off from any previous session you ran before installing `xc`, or `--resume` back into an existing session in the target CLI.

## Install

### From source (local link)
```bash
git clone https://github.com/AnishNavali/cross-code.git
cd cross-code
npm install
npm run build
npm link
```

### Install from npm
```bash
npm install -g @anishnavali/cross-code
```

## Quick Start

```bash
# Start a coding session tracked by xc
xc start pi

# Hit a limit? Exit pi and switch to codex with your next task
xc switch codex "Finish the auth unit tests"

# Already ran a session in pi BEFORE using xc? Switch straight to agy:
xc switch agy --from pi "Continue where we left off on the router"

# Silent context load (0 wasted turns on pi, claude, aider)
xc switch claude --from agy
```

## Commands

| Command | Description |
|---|---|
| `xc start <agent> [prompt...]` | Start a session (`--resume [id]` to resume an existing one) |
| `xc switch <agent> [prompt...]` | Switch to `<agent>` with raw transcript handoff |
| `xc sessions [agent]` | List previous sessions for this project (`--all` for all projects) |
| `xc import <agent>` | Pull the latest (or `--session <id>` / `--file <path>`) session into `.crosscode/` |
| `xc status` | Show active agent, captured sessions, and switch history |
| `xc log [-n 15]` | Print recent turns in the shared transcript |
| `xc export [--to <agent>]` | Print the formatted handoff prompt to stdout |

### Useful `xc switch` flags
- `--from <agent>` — Pull the latest session from `<agent>` before switching (works even if you ran it outside `xc`).
- `--from-session <id>` — Pull a specific previous session by ID/prefix or file path (auto-detects the agent).
- `--resume [sessionId]` — Resume an existing session in the target agent instead of starting a new one.
- `--note "<text>"` — Add a short handoff note at the top of the transcript.
- `--max-turns <n>` / `--max-chars <n>` — Control the transcript window (defaults: `30` turns / `48000` chars).
- `--no-git` — Omit the current `git branch` and `git status --short` snapshot.
- `--dry-run` — Write `.crosscode/handoff.md` and print the launch command without executing it.

## Supported Agents

| Agent | Aliases | Native Session Source | Handoff Launch | Silent Load |
|---|---|---|---|---|
| `pi` | `pi` | `~/.pi/agent/sessions/--<project>--/*.jsonl` | `pi --append-system-prompt .crosscode/handoff.md` | Yes |
| `codex` | `codex` | `~/.codex/sessions/YYYY/MM/DD/*.jsonl` | `codex "<prompt>"` / `codex resume <id> "<prompt>"` | — |
| `agy` | `agy`, `antigravity` | `~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl` | `agy -i "<prompt>"` / `agy -r <id> -i "<prompt>"` | — |
| `claude` | `claude`, `claude-code`, `cc` | `~/.claude/projects/<encoded-cwd>/*.jsonl` | `claude --append-system-prompt "<handoff>"` | Yes |
| `opencode` | `opencode`, `oc` | `~/.local/share/opencode/storage/` | `opencode --prompt "<prompt>"` / `opencode -s <id> --prompt "<prompt>"` | — |
| `gemini` | `gemini`, `gemini-cli` | `~/.gemini/tmp/<hash>/chats/session-*.json` | `gemini -i "<prompt>"` / `gemini --resume <id> -i "<prompt>"` | — |
| `aider` | `aider` | `.aider.chat.history.md` | `aider --read .crosscode/handoff.md` | Yes |

## Project State & Privacy

All handoff data is stored locally in `.crosscode/` (`state.json`, `transcript.jsonl`, `handoff.md`) inside your project directory. Add `.crosscode/` to your project's `.gitignore` (or global gitignore) so personal transcripts aren't committed.

## Contributing

Contributions — especially new agent adapters — are very welcome! See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE) © 2026 AnishNavali
