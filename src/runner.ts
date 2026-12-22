import { spawn } from "node:child_process";
import type { AgentName, SessionSnapshot } from "./types.js";
import { getAdapter } from "./adapters/index.js";
import {
  appendTranscriptTurns,
  loadProjectState,
  saveProjectState,
} from "./state.js";

export interface RunAgentOptions {
  agent: AgentName;
  cwd: string;
  prompt?: string;
  handoffFilePath?: string;
  handoffContent?: string;
  resumeSessionId?: string;
  extraArgs?: string[];
  dryRun?: boolean;
}

export interface RunAgentResult {
  exitCode: number;
  capturedSession: SessionSnapshot | null;
  newTurnsCount: number;
}

/**
 * Spawns the target CLI interactively, waits for it to exit, and then
 * captures its newly created/updated session transcript into `.crosscode/`.
 */
export async function runAgentInteractive(
  options: RunAgentOptions
): Promise<RunAgentResult> {
  const adapter = getAdapter(options.agent);
  const args = adapter.buildLaunchArgs({
    cwd: options.cwd,
    prompt: options.prompt,
    handoffFilePath: options.handoffFilePath,
    handoffContent: options.handoffContent,
    resumeSessionId: options.resumeSessionId,
    extraArgs: options.extraArgs,
  });

  if (options.dryRun) {
    console.log(`[dry-run] Would execute: ${adapter.binary} ${args.map((a) => JSON.stringify(a)).join(" ")}`);
    return { exitCode: 0, capturedSession: null, newTurnsCount: 0 };
  }

  const beforeSnapshot = adapter.snapshotBeforeLaunch(options.cwd);

  const exitCode = await new Promise<number>((resolve, reject) => {
    const child = spawn(adapter.binary, args, {
      cwd: options.cwd,
      stdio: "inherit",
      env: process.env,
    });

    child.on("error", (err) => {
      reject(
        new Error(
          `Failed to launch "${adapter.binary}": ${err.message}. Is it installed and on your PATH?`
        )
      );
    });

    child.on("exit", (code, signal) => {
      if (signal) {
        resolve(1);
      } else {
        resolve(code ?? 0);
      }
    });
  });

  // Capture any turns produced during this interactive session
  let capturedSession: SessionSnapshot | null = null;
  let newTurnsCount = 0;

  try {
    capturedSession = adapter.findLatestSession(options.cwd, beforeSnapshot);
    if (capturedSession && capturedSession.turns.length > 0) {
      const state = loadProjectState(options.cwd);
      const beforeTotal = state.lastSessions[options.agent]?.turnCount ?? 0;
      appendTranscriptTurns(options.cwd, capturedSession.turns);
      state.activeAgent = options.agent;
      state.lastSessions[options.agent] = {
        sessionId: capturedSession.sessionId,
        filePath: capturedSession.filePath,
        capturedAt: new Date().toISOString(),
        turnCount: capturedSession.turns.length,
      };
      saveProjectState(options.cwd, state);
      newTurnsCount = Math.max(0, capturedSession.turns.length - beforeTotal);
    }
  } catch (err) {
    console.error(
      `[cross-code] Warning: could not capture ${options.agent} session: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }

  return { exitCode, capturedSession, newTurnsCount };
}
