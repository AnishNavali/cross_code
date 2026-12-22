#!/usr/bin/env node
import { Command } from "commander";
import path from "node:path";
import { getAdapter } from "./adapters/index.js";
import { formatHandoffPrompt } from "./handoff.js";
import { runAgentInteractive } from "./runner.js";
import {
  appendTranscriptTurns,
  getGitContext,
  loadProjectState,
  loadTranscript,
  recordSwitch,
  saveProjectState,
  writeHandoffFile,
} from "./state.js";
import { normalizeAgentName, VALID_AGENTS, type AgentName } from "./types.js";

const program = new Command();

program
  .name("xc")
  .description(
    "Cross-Code: switch between pi, codex, agy, claude, opencode, gemini, and aider CLIs with raw transcript handoff"
  )
  .version("0.1.0");

function resolveCwd(dir?: string): string {
  return path.resolve(dir ?? process.cwd());
}

function syncFromAgent(
  cwd: string,
  agent: AgentName,
  explicitIdOrFile?: string
): { added: number; sessionId?: string } {
  const adapter = getAdapter(agent);
  const snapshot = explicitIdOrFile
    ? adapter.findSessionById(cwd, explicitIdOrFile)
    : adapter.findLatestSession(cwd);

  if (!snapshot) {
    return { added: 0 };
  }

  const before = loadTranscript(cwd).length;
  const after = appendTranscriptTurns(cwd, snapshot.turns).length;
  const state = loadProjectState(cwd);
  state.lastSessions[agent] = {
    sessionId: snapshot.sessionId,
    filePath: snapshot.filePath,
    capturedAt: new Date().toISOString(),
    turnCount: snapshot.turns.length,
  };
  saveProjectState(cwd, state);
  return { added: after - before, sessionId: snapshot.sessionId };
}

function resolveResumeSessionId(
  cwd: string,
  agent: AgentName,
  resumeOpt?: string | boolean
): string | undefined {
  if (!resumeOpt) return undefined;
  const adapter = getAdapter(agent);
  if (typeof resumeOpt === "string") {
    const snap = adapter.findSessionById(cwd, resumeOpt);
    if (!snap) {
      throw new Error(
        `Could not find ${agent} session matching "${resumeOpt}". Run \`xc sessions ${agent}\` to list available sessions.`
      );
    }
    return snap.sessionId;
  }
  // --resume with no value: use last captured session for this project, or latest on disk
  const state = loadProjectState(cwd);
  const recorded = state.lastSessions[agent]?.sessionId;
  if (recorded) return recorded;
  const latest = adapter.findLatestSession(cwd);
  if (!latest) {
    throw new Error(
      `No previous ${agent} session found for ${cwd}. Omit --resume to start a fresh session.`
    );
  }
  return latest.sessionId;
}

program
  .command("sessions [agent]")
  .description("List previous sessions from pi, codex, and/or agy")
  .option("-a, --all", "Include sessions from all projects (not just cwd)")
  .option("-n, --limit <n>", "Max sessions per agent", "10")
  .option("-d, --dir <path>", "Project directory (defaults to cwd)")
  .action(
    (
      agentArg: string | undefined,
      opts: { all?: boolean; limit: string; dir?: string }
    ) => {
      const cwd = resolveCwd(opts.dir);
      const limit = Number.parseInt(opts.limit, 10) || 10;
      const agents: AgentName[] = agentArg
        ? [normalizeAgentName(agentArg)]
        : [...VALID_AGENTS];

      let totalFound = 0;
      for (const agent of agents) {
        const list = getAdapter(agent).listSessions(cwd, {
          all: opts.all,
          limit,
        });
        if (list.length === 0) continue;
        totalFound += list.length;
        console.log(`\n=== ${agent} (${list.length}) ===`);
        for (const s of list) {
          const shortId = s.sessionId.slice(0, 12);
          const date = s.updatedAt.slice(0, 16).replace("T", " ");
          console.log(
            `  ${shortId}  ${date}  (${s.turnCount} turns)  ${s.preview}`
          );
        }
      }

      if (totalFound === 0) {
        console.log(
          `[xc] No previous sessions found for ${cwd}. Try \`xc sessions --all\`.`
        );
      }
    }
  );

program
  .command("start <agent> [prompt...]")
  .description("Start a coding session with pi, codex, or agy and track its transcript")
  .option("-r, --resume [sessionId]", "Resume a previous session for this agent (latest if no ID given)")
  .option("-d, --dir <path>", "Project directory (defaults to cwd)")
  .option("--dry-run", "Show the command without launching")
  .action(
    async (
      agentArg: string,
      promptParts: string[],
      opts: { resume?: string | boolean; dir?: string; dryRun?: boolean }
    ) => {
      const agent = normalizeAgentName(agentArg);
      const cwd = resolveCwd(opts.dir);
      const prompt = promptParts.length > 0 ? promptParts.join(" ") : undefined;
      const resumeSessionId = resolveResumeSessionId(cwd, agent, opts.resume);

      const state = loadProjectState(cwd);
      state.activeAgent = agent;
      saveProjectState(cwd, state);

      console.log(
        `[xc] ${resumeSessionId ? `Resuming ${agent} (${resumeSessionId})` : `Starting ${agent}`} in ${cwd}...`
      );
      const result = await runAgentInteractive({
        agent,
        cwd,
        prompt,
        resumeSessionId,
        dryRun: opts.dryRun,
      });

      if (!opts.dryRun) {
        if (result.capturedSession) {
          console.log(
            `[xc] Captured ${result.capturedSession.turns.length} turns from ${agent} (${result.capturedSession.sessionId}).`
          );
        } else {
          console.log(`[xc] ${agent} exited (no new session transcript detected).`);
        }
      }
      process.exitCode = result.exitCode;
    }
  );

program
  .command("switch <agent> [prompt...]")
  .description("Switch to another CLI and hand off the raw transcript (optional next prompt)")
  .option("-f, --from <agent>", "Pull session from this outgoing agent before switching")
  .option("--from-session <id>", "Specific previous session ID (or prefix/path) to hand off from")
  .option("-r, --resume [sessionId]", "Resume an existing session in the target agent instead of starting fresh")
  .option("-n, --note <text>", "Optional handoff note for the incoming agent")
  .option("--max-turns <n>", "Maximum recent turns to include", "30")
  .option("--max-chars <n>", "Maximum character budget for transcript", "48000")
  .option("--no-git", "Omit git branch/status snapshot from handoff")
  .option("-d, --dir <path>", "Project directory (defaults to cwd)")
  .option("--dry-run", "Generate handoff and show launch command without launching")
  .action(
    async (
      agentArg: string,
      promptParts: string[],
      opts: {
        from?: string;
        fromSession?: string;
        resume?: string | boolean;
        note?: string;
        maxTurns: string;
        maxChars: string;
        git: boolean;
        dir?: string;
        dryRun?: boolean;
      }
    ) => {
      const toAgent = normalizeAgentName(agentArg);
      const targetAdapter = getAdapter(toAgent);
      const cwd = resolveCwd(opts.dir);
      const userPrompt =
        promptParts.length > 0 ? promptParts.join(" ") : undefined;
      const state = loadProjectState(cwd);
      let fromAgent = opts.from
        ? normalizeAgentName(opts.from)
        : state.activeAgent;

      if (opts.fromSession && !fromAgent) {
        // Auto-detect which agent owns --from-session
        for (const candidate of VALID_AGENTS) {
          if (getAdapter(candidate).findSessionById(cwd, opts.fromSession)) {
            fromAgent = candidate;
            break;
          }
        }
        if (!fromAgent) {
          throw new Error(
            `Could not find session "${opts.fromSession}" in any supported agent. Run \`xc sessions --all\` to list IDs.`
          );
        }
      }

      if (fromAgent) {
        const { added, sessionId } = syncFromAgent(
          cwd,
          fromAgent,
          opts.fromSession
        );
        if (opts.fromSession && !sessionId) {
          throw new Error(
            `Could not find ${fromAgent} session matching "${opts.fromSession}".`
          );
        }
        if (added > 0) {
          console.log(
            `[xc] Synced ${added} new turn(s) from ${fromAgent}${sessionId ? ` (${sessionId.slice(0, 12)})` : ""}.`
          );
        }
      }

      const resumeSessionId = resolveResumeSessionId(cwd, toAgent, opts.resume);
      const turns = loadTranscript(cwd);
      const gitContext = opts.git ? getGitContext(cwd) : null;
      const isSilent = Boolean(targetAdapter.supportsSilentHandoff);
      const { prompt: handoffText, includedTurns, truncated } = formatHandoffPrompt({
        fromAgent,
        toAgent,
        projectDir: cwd,
        turns,
        maxTurns: Number.parseInt(opts.maxTurns, 10) || 30,
        maxChars: Number.parseInt(opts.maxChars, 10) || 48_000,
        gitContext,
        note: opts.note,
        userPrompt: isSilent ? undefined : userPrompt,
        silent: isSilent,
      });

      const handoffFilePath = writeHandoffFile(cwd, handoffText);
      recordSwitch(state, fromAgent, toAgent, includedTurns, opts.note);
      saveProjectState(cwd, state);

      console.log(
        `[xc] Handing off ${includedTurns} turn(s)${truncated ? " (trimmed)" : ""} ${
          fromAgent ? `from ${fromAgent} ` : ""
        }-> ${toAgent}${resumeSessionId ? ` (resuming ${resumeSessionId.slice(0, 12)})` : ""}${
          isSilent ? " [silent context load]" : ""
        }`
      );
      console.log(`[xc] Handoff saved to ${handoffFilePath}`);

      const result = await runAgentInteractive({
        agent: toAgent,
        cwd,
        prompt: isSilent ? userPrompt : handoffText,
        handoffFilePath: isSilent ? handoffFilePath : undefined,
        handoffContent: isSilent ? handoffText : undefined,
        resumeSessionId,
        dryRun: opts.dryRun,
      });

      if (!opts.dryRun && result.capturedSession) {
        console.log(
          `[xc] Captured ${result.capturedSession.turns.length} turns from ${toAgent} (${result.capturedSession.sessionId}).`
        );
      }
      process.exitCode = result.exitCode;
    }
  );

program
  .command("import <agent>")
  .description("Import the latest (or specified) session from pi, codex, or agy into .crosscode/")
  .option("--session <id>", "Session ID (or prefix) to import")
  .option("--file <path>", "Explicit path to a session .jsonl file")
  .option("-d, --dir <path>", "Project directory (defaults to cwd)")
  .action(
    (agentArg: string, opts: { session?: string; file?: string; dir?: string }) => {
      const agent = normalizeAgentName(agentArg);
      const cwd = resolveCwd(opts.dir);
      const { added, sessionId } = syncFromAgent(
        cwd,
        agent,
        opts.file ?? opts.session
      );
      const total = loadTranscript(cwd).length;
      console.log(
        `[xc] Imported ${added} new turn(s) from ${agent}${sessionId ? ` (${sessionId.slice(0, 12)})` : ""}. Total shared turns: ${total}.`
      );
    }
  );

program
  .command("status")
  .description("Show active agent, captured sessions, and switch history")
  .option("-d, --dir <path>", "Project directory (defaults to cwd)")
  .action((opts: { dir?: string }) => {
    const cwd = resolveCwd(opts.dir);
    const state = loadProjectState(cwd);
    const turns = loadTranscript(cwd);

    console.log(`Project:      ${state.projectDir}`);
    console.log(`Active agent: ${state.activeAgent ?? "(none)"}`);
    console.log(`Shared turns: ${turns.length}`);
    console.log(`Last updated: ${state.lastUpdatedAt}`);

    const sessionEntries = Object.entries(state.lastSessions);
    if (sessionEntries.length > 0) {
      console.log("\nCaptured sessions:");
      for (const [agent, info] of sessionEntries) {
        if (!info) continue;
        console.log(
          `  - ${agent}: ${info.turnCount} turns (${info.sessionId}) @ ${info.capturedAt}`
        );
      }
    }

    if (state.history.length > 0) {
      console.log("\nRecent switches:");
      for (const h of state.history.slice(-10)) {
        console.log(
          `  - ${h.timestamp}: ${h.from ?? "start"} -> ${h.to} (${h.turnsTransferred} turns)${
            h.note ? ` — "${h.note}"` : ""
          }`
        );
      }
    }
  });

program
  .command("log")
  .description("Display recent turns in the shared transcript")
  .option("-n, --tail <n>", "Number of recent turns to show", "10")
  .option("-d, --dir <path>", "Project directory (defaults to cwd)")
  .action((opts: { tail: string; dir?: string }) => {
    const cwd = resolveCwd(opts.dir);
    const turns = loadTranscript(cwd);
    const count = Number.parseInt(opts.tail, 10) || 10;
    const slice = turns.slice(-count);

    if (slice.length === 0) {
      console.log("[xc] No shared transcript turns recorded yet.");
      return;
    }

    for (const t of slice) {
      const header = `[${t.agent}] ${t.role.toUpperCase()}${t.timestamp ? ` (${t.timestamp})` : ""}`;
      console.log(header);
      console.log(t.content.slice(0, 400) + (t.content.length > 400 ? "..." : ""));
      console.log("---");
    }
  });

program
  .command("export")
  .description("Print the formatted raw-transcript handoff prompt to stdout")
  .option("--to <agent>", "Target agent label", "codex")
  .option("--max-turns <n>", "Maximum recent turns to include", "30")
  .option("--max-chars <n>", "Maximum character budget", "48000")
  .option("-d, --dir <path>", "Project directory (defaults to cwd)")
  .action(
    (opts: { to: string; maxTurns: string; maxChars: string; dir?: string }) => {
      const cwd = resolveCwd(opts.dir);
      const state = loadProjectState(cwd);
      const turns = loadTranscript(cwd);
      const { prompt } = formatHandoffPrompt({
        fromAgent: state.activeAgent,
        toAgent: normalizeAgentName(opts.to),
        projectDir: cwd,
        turns,
        maxTurns: Number.parseInt(opts.maxTurns, 10) || 30,
        maxChars: Number.parseInt(opts.maxChars, 10) || 48_000,
        gitContext: getGitContext(cwd),
      });
      process.stdout.write(prompt + "\n");
    }
  );

program.parseAsync(process.argv).catch((err) => {
  console.error(`[xc] Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
