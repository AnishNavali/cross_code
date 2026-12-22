import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import type { AgentName, ProjectState, TranscriptTurn } from "./types.js";

export const STATE_DIR_NAME = ".crosscode";
const STATE_FILE = "state.json";
const TRANSCRIPT_FILE = "transcript.jsonl";
const HANDOFF_FILE = "handoff.md";

export function getStateDir(projectDir: string): string {
  return path.join(path.resolve(projectDir), STATE_DIR_NAME);
}

export function ensureStateDir(projectDir: string): string {
  const dir = getStateDir(projectDir);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function loadProjectState(projectDir: string): ProjectState {
  const resolved = path.resolve(projectDir);
  const statePath = path.join(getStateDir(resolved), STATE_FILE);
  if (fs.existsSync(statePath)) {
    try {
      const raw = fs.readFileSync(statePath, "utf8");
      return JSON.parse(raw) as ProjectState;
    } catch {
      // Fall through to fresh state if corrupted
    }
  }
  return {
    version: 1,
    projectDir: resolved,
    lastUpdatedAt: new Date().toISOString(),
    lastSessions: {},
    history: [],
  };
}

export function saveProjectState(projectDir: string, state: ProjectState): void {
  const dir = ensureStateDir(projectDir);
  state.lastUpdatedAt = new Date().toISOString();
  fs.writeFileSync(
    path.join(dir, STATE_FILE),
    JSON.stringify(state, null, 2) + "\n",
    "utf8"
  );
}

export function loadTranscript(projectDir: string): TranscriptTurn[] {
  const filePath = path.join(getStateDir(projectDir), TRANSCRIPT_FILE);
  if (!fs.existsSync(filePath)) return [];
  const lines = fs.readFileSync(filePath, "utf8").split("\n").filter(Boolean);
  const turns: TranscriptTurn[] = [];
  for (const line of lines) {
    try {
      turns.push(JSON.parse(line) as TranscriptTurn);
    } catch {
      // Skip malformed line
    }
  }
  return turns;
}

/**
 * Append new turns to the project's shared transcript, deduplicating
 * against already-recorded turns from the same session.
 */
export function appendTranscriptTurns(
  projectDir: string,
  newTurns: TranscriptTurn[]
): TranscriptTurn[] {
  const dir = ensureStateDir(projectDir);
  const existing = loadTranscript(projectDir);

  const seen = new Set(
    existing.map(
      (t) => `${t.agent}|${t.sessionId ?? ""}|${t.role}|${t.content.slice(0, 200)}`
    )
  );

  const toAppend: TranscriptTurn[] = [];
  for (const turn of newTurns) {
    const key = `${turn.agent}|${turn.sessionId ?? ""}|${turn.role}|${turn.content.slice(0, 200)}`;
    if (!seen.has(key)) {
      seen.add(key);
      toAppend.push(turn);
    }
  }

  if (toAppend.length > 0) {
    const filePath = path.join(dir, TRANSCRIPT_FILE);
    const payload = toAppend.map((t) => JSON.stringify(t)).join("\n") + "\n";
    fs.appendFileSync(filePath, payload, "utf8");
  }

  return [...existing, ...toAppend];
}

export function writeHandoffFile(projectDir: string, content: string): string {
  const dir = ensureStateDir(projectDir);
  const filePath = path.join(dir, HANDOFF_FILE);
  fs.writeFileSync(filePath, content, "utf8");
  return filePath;
}

export function getGitContext(projectDir: string): string | null {
  try {
    const branch = execFileSync("git", ["branch", "--show-current"], {
      cwd: projectDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const status = execFileSync("git", ["status", "--short"], {
      cwd: projectDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const lines: string[] = [];
    if (branch) lines.push(`Branch: ${branch}`);
    if (status) {
      lines.push("Working tree:");
      lines.push(status);
    } else {
      lines.push("Working tree: clean");
    }
    return lines.join("\n");
  } catch {
    return null;
  }
}

export function recordSwitch(
  state: ProjectState,
  from: AgentName | undefined,
  to: AgentName,
  turnsTransferred: number,
  note?: string
): void {
  state.activeAgent = to;
  state.history.push({
    from,
    to,
    timestamp: new Date().toISOString(),
    turnsTransferred,
    note,
  });
}
