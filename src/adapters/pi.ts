import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AgentAdapter,
  LaunchOptions,
  SessionSnapshot,
  SessionSummary,
  TranscriptTurn,
} from "../types.js";
import {
  extractPreview,
  extractTextContent,
  findNewestChangedFile,
  normalizePathForCompare,
  snapshotFiles,
} from "./utils.js";

function getPiSessionsRoot(): string {
  return (
    process.env.PI_CODING_AGENT_SESSION_DIR ??
    path.join(os.homedir(), ".pi", "agent", "sessions")
  );
}

/**
 * Pi encodes project directories as `--Users-foo-bar--` under ~/.pi/agent/sessions.
 */
export function encodePiProjectDir(cwd: string): string {
  const cleaned = path.resolve(cwd).replace(/^\/+/, "").replace(/\/+$/, "");
  return `--${cleaned.replace(/\//g, "-")}--`;
}

function findPiProjectSessionDir(cwd: string): string | null {
  const root = getPiSessionsRoot();
  if (!fs.existsSync(root)) return null;

  const expected = encodePiProjectDir(cwd);
  const direct = path.join(root, expected);
  if (fs.existsSync(direct)) return direct;

  // Case-insensitive match (macOS APFS paths can vary in casing)
  const expectedLower = expected.toLowerCase();
  try {
    for (const entry of fs.readdirSync(root)) {
      if (entry.toLowerCase() === expectedLower) {
        return path.join(root, entry);
      }
    }
  } catch {
    return null;
  }
  return null;
}

export const piAdapter: AgentAdapter = {
  name: "pi",
  binary: "pi",
  supportsSilentHandoff: true,

  snapshotBeforeLaunch(cwd: string): Map<string, number> {
    const dir = findPiProjectSessionDir(cwd) ?? getPiSessionsRoot();
    return snapshotFiles(dir, (f) => f.endsWith(".jsonl"), 2);
  },

  findLatestSession(
    cwd: string,
    beforeSnapshot?: Map<string, number>
  ): SessionSnapshot | null {
    const projectDir = findPiProjectSessionDir(cwd);
    const searchRoot = projectDir ?? getPiSessionsRoot();
    const current = snapshotFiles(searchRoot, (f) => f.endsWith(".jsonl"), 2);

    const changed = beforeSnapshot
      ? findNewestChangedFile(current, beforeSnapshot)
      : null;
    if (changed) {
      return this.parseSessionFile(changed);
    }

    // Otherwise pick the newest session file for this project
    const sorted = [...current.entries()].sort((a, b) => b[1] - a[1]);
    const targetNorm = normalizePathForCompare(cwd);

    for (const [filePath] of sorted) {
      if (projectDir) {
        return this.parseSessionFile(filePath);
      }
      const snap = this.parseSessionFile(filePath);
      if (snap.cwd && normalizePathForCompare(snap.cwd) === targetNorm) {
        return snap;
      }
    }
    return null;
  },

  listSessions(
    cwd: string,
    options?: { all?: boolean; limit?: number }
  ): SessionSummary[] {
    const limit = options?.limit ?? 15;
    const projectDir = options?.all ? null : findPiProjectSessionDir(cwd);
    const searchRoot = projectDir ?? getPiSessionsRoot();
    const current = snapshotFiles(searchRoot, (f) => f.endsWith(".jsonl"), 2);
    const sorted = [...current.entries()].sort((a, b) => b[1] - a[1]);
    const targetNorm = normalizePathForCompare(cwd);
    const results: SessionSummary[] = [];

    for (const [filePath] of sorted) {
      if (results.length >= limit) break;
      try {
        const snap = this.parseSessionFile(filePath);
        if (
          !options?.all &&
          !projectDir &&
          snap.cwd &&
          normalizePathForCompare(snap.cwd) !== targetNorm
        ) {
          continue;
        }
        results.push({
          agent: "pi",
          sessionId: snap.sessionId,
          filePath: snap.filePath,
          cwd: snap.cwd,
          updatedAt: snap.updatedAt,
          turnCount: snap.turns.length,
          preview: extractPreview(snap.turns),
        });
      } catch {
        continue;
      }
    }
    return results;
  },

  findSessionById(_cwd: string, idOrPath: string): SessionSnapshot | null {
    if (fs.existsSync(idOrPath)) {
      return this.parseSessionFile(path.resolve(idOrPath));
    }
    const all = snapshotFiles(
      getPiSessionsRoot(),
      (f) => f.endsWith(".jsonl"),
      2
    );
    const needle = idOrPath.toLowerCase();
    for (const filePath of all.keys()) {
      if (path.basename(filePath).toLowerCase().includes(needle)) {
        return this.parseSessionFile(filePath);
      }
    }
    for (const filePath of all.keys()) {
      try {
        const snap = this.parseSessionFile(filePath);
        if (snap.sessionId.toLowerCase().startsWith(needle)) {
          return snap;
        }
      } catch {
        continue;
      }
    }
    return null;
  },

  parseSessionFile(filePath: string): SessionSnapshot {
    const raw = fs.readFileSync(filePath, "utf8");
    const lines = raw.split("\n").filter(Boolean);
    let sessionId = path.basename(filePath, ".jsonl");
    let cwd: string | undefined;
    const turns: TranscriptTurn[] = [];

    for (const line of lines) {
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }

      if (obj.type === "session") {
        if (typeof obj.id === "string") sessionId = obj.id;
        if (typeof obj.cwd === "string") cwd = obj.cwd;
        continue;
      }

      if (obj.type === "message" && obj.message && typeof obj.message === "object") {
        const msg = obj.message as Record<string, unknown>;
        const role = msg.role;
        if (role !== "user" && role !== "assistant") continue;

        const text = extractTextContent(msg.content);
        const toolSummary: string[] = [];
        if (Array.isArray(msg.content)) {
          for (const block of msg.content) {
            if (
              block &&
              typeof block === "object" &&
              (block as Record<string, unknown>).type === "toolCall" &&
              typeof (block as Record<string, unknown>).name === "string"
            ) {
              toolSummary.push((block as Record<string, unknown>).name as string);
            }
          }
        }

        if (!text && toolSummary.length === 0) continue;

        turns.push({
          role,
          content: text || "(tool call)",
          timestamp:
            typeof obj.timestamp === "string" ? obj.timestamp : undefined,
          agent: "pi",
          sessionId,
          toolSummary: toolSummary.length > 0 ? toolSummary : undefined,
        });
      }
    }

    const stat = fs.statSync(filePath);
    return {
      agent: "pi",
      sessionId,
      filePath,
      cwd,
      updatedAt: stat.mtime.toISOString(),
      turns,
    };
  },

  buildLaunchArgs(options: LaunchOptions): string[] {
    const args: string[] = [...(options.extraArgs ?? [])];
    if (options.resumeSessionId) {
      args.push("--session", options.resumeSessionId);
    }
    if (options.handoffFilePath) {
      args.push("--append-system-prompt", options.handoffFilePath);
    }
    if (options.prompt) {
      args.push(options.prompt);
    }
    return args;
  },
};
