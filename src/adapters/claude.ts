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

function getClaudeProjectsRoot(): string {
  return path.join(os.homedir(), ".claude", "projects");
}

/**
 * Claude Code encodes project directories by replacing path separators with `-`
 * (e.g. `/Users/alice/app` -> `-Users-alice-app`).
 */
export function encodeClaudeProjectDir(cwd: string): string {
  return path.resolve(cwd).replace(/[\/\\]/g, "-");
}

function findClaudeProjectDir(cwd: string): string | null {
  const root = getClaudeProjectsRoot();
  if (!fs.existsSync(root)) return null;

  const expected = encodeClaudeProjectDir(cwd);
  const direct = path.join(root, expected);
  if (fs.existsSync(direct)) return direct;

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

export const claudeAdapter: AgentAdapter = {
  name: "claude",
  binary: "claude",
  supportsSilentHandoff: true,

  snapshotBeforeLaunch(cwd: string): Map<string, number> {
    const dir = findClaudeProjectDir(cwd) ?? getClaudeProjectsRoot();
    return snapshotFiles(dir, (f) => f.endsWith(".jsonl"), 2);
  },

  findLatestSession(
    cwd: string,
    beforeSnapshot?: Map<string, number>
  ): SessionSnapshot | null {
    const projectDir = findClaudeProjectDir(cwd);
    const searchRoot = projectDir ?? getClaudeProjectsRoot();
    const current = snapshotFiles(searchRoot, (f) => f.endsWith(".jsonl"), 2);

    const changed = beforeSnapshot
      ? findNewestChangedFile(current, beforeSnapshot)
      : null;
    if (changed) {
      return this.parseSessionFile(changed);
    }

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
    const projectDir = options?.all ? null : findClaudeProjectDir(cwd);
    const searchRoot = projectDir ?? getClaudeProjectsRoot();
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
          agent: "claude",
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
      getClaudeProjectsRoot(),
      (f) => f.endsWith(".jsonl"),
      2
    );
    const needle = idOrPath.toLowerCase();
    for (const filePath of all.keys()) {
      if (path.basename(filePath).toLowerCase().includes(needle)) {
        return this.parseSessionFile(filePath);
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

      if (typeof obj.sessionId === "string") sessionId = obj.sessionId;
      if (typeof obj.cwd === "string" && !cwd) cwd = obj.cwd;

      if (obj.isSidechain === true) continue;
      if (obj.type !== "user" && obj.type !== "assistant") continue;

      const msg =
        obj.message && typeof obj.message === "object"
          ? (obj.message as Record<string, unknown>)
          : null;
      if (!msg) continue;

      const role = msg.role === "user" || msg.role === "assistant" ? msg.role : obj.type;
      const text = extractTextContent(msg.content);
      const toolSummary: string[] = [];
      if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (
            block &&
            typeof block === "object" &&
            (block as Record<string, unknown>).type === "tool_use" &&
            typeof (block as Record<string, unknown>).name === "string"
          ) {
            toolSummary.push((block as Record<string, unknown>).name as string);
          }
        }
      }

      if (!text && toolSummary.length === 0) continue;

      turns.push({
        role,
        content: text || "(tool use)",
        timestamp:
          typeof obj.timestamp === "string" ? obj.timestamp : undefined,
        agent: "claude",
        sessionId,
        toolSummary: toolSummary.length > 0 ? toolSummary : undefined,
      });
    }

    const stat = fs.statSync(filePath);
    return {
      agent: "claude",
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
      args.push("--resume", options.resumeSessionId);
    }
    if (options.handoffContent) {
      args.push("--append-system-prompt", options.handoffContent);
    }
    if (options.prompt) {
      args.push(options.prompt);
    }
    return args;
  },
};
