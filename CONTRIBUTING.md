# Contributing to cross-code

Contributions are welcome! Whether it's adding support for another coding CLI, fixing a session parser edge case, or improving handoff ergonomics, here's how to get started.

## Development Setup

```bash
git clone https://github.com/AnishNavali/cross-code.git
cd cross-code
npm install
npm run build
npm test
```

## Adding a New Coding Agent Adapter

1. Add the agent's canonical name (and any CLI aliases) to `AgentName`, `VALID_AGENTS`, and `normalizeAgentName` in `src/types.ts`.
2. Create `src/adapters/<agent>.ts` implementing the `AgentAdapter` interface:
   - `snapshotBeforeLaunch(cwd)` — snapshot session files/mtimes before launch.
   - `findLatestSession(cwd, beforeSnapshot?)` — locate the newest session for `cwd`.
   - `listSessions(cwd, options?)` — list previous sessions for `xc sessions`.
   - `findSessionById(cwd, idOrPath)` — look up a specific session by ID/prefix or path.
   - `parseSessionFile(filePath)` — parse native session logs into `TranscriptTurn[]`.
   - `buildLaunchArgs(options)` — build interactive CLI flags (set `supportsSilentHandoff: true` if the CLI can load context via `--append-system-prompt`, `--read`, etc. without burning turn 1).
3. Register the adapter in `src/adapters/index.ts`.
4. Add parser and `buildLaunchArgs` unit tests in `src/test/adapters.test.ts`.
5. Update the Supported Agents table in `README.md`.

## Pull Request Checklist

- `npm run typecheck` passes cleanly
- `npm run build` succeeds
- `npm test` passes with tests covering your changes
