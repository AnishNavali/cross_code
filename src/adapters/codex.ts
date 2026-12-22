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

function getCodexSessionsRoot(): string {
  return path.join(os.homedir(), ".codex", "sessions");
}

function readCodexSessionCwd(filePath: string): string | undefined {
  try {
    const fd = fs.openSync(filePath, "r");
    const buf = Buffer.alloc(8192);
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    const firstLine = buf.toString("utf8", 0, bytesRead).split("\n")[0];
    if (!firstLine) return undefined;
    const obj = JSON.parse(firstLine) as {
      type?: string;
      payload?: { cwd?: string };
    };
    if (obj.type === "session_meta" && typeof obj.payload?.cwd === "string") {
      return obj.payload.cwd;
    }
  } catch {
    // ignore
  }
  return undefined;
}

export const codexAdapter: AgentAdapter = {
  name: "codex",
  binary: "codex",

  snapshotBeforeLaunch(_cwd: string): Map<string, number> {
    return snapshotFiles(
      getCodexSessionsRoot(),
      (f) => f.endsWith(".jsonl"),
      4
    );
  },

  findLatestSession(
    cwd: string,
    beforeSnapshot?: Map<string, number>
  ): SessionSnapshot | null {
    const current = snapshotFiles(
      getCodexSessionsRoot(),
      (f) => f.endsWith(".jsonl"),
      4
    );

    const changed = beforeSnapshot
      ? findNewestChangedFile(current, beforeSnapshot)
      : null;
    if (changed) {
      return this.parseSessionFile(changed);
    }

    const targetNorm = normalizePathForCompare(cwd);
    const sorted = [...current.entries()].sort((a, b) => b[1] - a[1]);

    for (const [filePath] of sorted.slice(0, 60)) {
      const sessionCwd = readCodexSessionCwd(filePath);
      if (sessionCwd && normalizePathForCompare(sessionCwd) === targetNorm) {
        return this.parseSessionFile(filePath);
      }
    }
    return null;
  },

  listSessions(
    cwd: string,
    options?: { all?: boolean; limit?: number }
  ): SessionSummary[] {
    const limit = options?.limit ?? 15;
    const current = snapshotFiles(
      getCodexSessionsRoot(),
      (f) => f.endsWith(".jsonl"),
      4
    );
    const sorted = [...current.entries()].sort((a, b) => b[1] - a[1]);
    const targetNorm = normalizePathForCompare(cwd);
    const results: SessionSummary[] = [];

    for (const [filePath] of sorted.slice(0, 120)) {
      if (results.length >= limit) break;
      if (!options?.all) {
        const sessionCwd = readCodexSessionCwd(filePath);
        if (!sessionCwd || normalizePathForCompare(sessionCwd) !== targetNorm) {
          continue;
        }
      }
      try {
        const snap = this.parseSessionFile(filePath);
        results.push({
          agent: "codex",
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
      getCodexSessionsRoot(),
      (f) => f.endsWith(".jsonl"),
      4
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

      if (
        obj.type === "session_meta" &&
        obj.payload &&
        typeof obj.payload === "object"
      ) {
        const payload = obj.payload as Record<string, unknown>;
        if (typeof payload.session_id === "string") sessionId = payload.session_id;
        else if (typeof payload.id === "string") sessionId = payload.id;
        if (typeof payload.cwd === "string") cwd = payload.cwd;
        continue;
      }

      if (
        obj.type === "response_item" &&
        obj.payload &&
        typeof obj.payload === "object"
      ) {
        const payload = obj.payload as Record<string, unknown>;
        if (payload.type !== "message") continue;
        const role = payload.role;
        if (role !== "user" && role !== "assistant") continue;

        const text = extractTextContent(payload.content);
        if (!text) continue;

        // Skip Codex internal instruction/environment wrapper messages
        if (
          role === "user" &&
          (text.startsWith("# AGENTS.md instructions") ||
            text.startsWith("<environment_context>") ||
            text.startsWith("<permissions instructions>"))
        ) {
          continue;
        }

        turns.push({
          role,
          content: text,
          timestamp:
            typeof obj.timestamp === "string" ? obj.timestamp : undefined,
          agent: "codex",
          sessionId,
        });
      }
    }

    const stat = fs.statSync(filePath);
    return {
      agent: "codex",
      sessionId,
      filePath,
      cwd,
      updatedAt: stat.mtime.toISOString(),
      turns,
    };
  },

  buildLaunchArgs(options: LaunchOptions): string[] {
    const args: string[] = [];
    if (options.resumeSessionId) {
      args.push("resume", options.resumeSessionId);
    }
    args.push(...(options.extraArgs ?? []));
    if (options.prompt) {
      args.push(options.prompt);
    }
    return args;
  },
};
