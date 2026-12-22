import crypto from "node:crypto";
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
  snapshotFiles,
} from "./utils.js";

function getGeminiTmpRoot(): string {
  return path.join(os.homedir(), ".gemini", "tmp");
}

function hashProjectPath(cwd: string): string {
  return crypto.createHash("sha256").update(path.resolve(cwd)).digest("hex");
}

function findGeminiProjectChatsDir(cwd: string): string | null {
  const dir = path.join(getGeminiTmpRoot(), hashProjectPath(cwd), "chats");
  return fs.existsSync(dir) ? dir : null;
}

export const geminiAdapter: AgentAdapter = {
  name: "gemini",
  binary: "gemini",

  snapshotBeforeLaunch(cwd: string): Map<string, number> {
    const root = findGeminiProjectChatsDir(cwd) ?? getGeminiTmpRoot();
    return snapshotFiles(
      root,
      (f) => path.basename(f).startsWith("session-") && f.endsWith(".json"),
      3
    );
  },

  findLatestSession(
    cwd: string,
    beforeSnapshot?: Map<string, number>
  ): SessionSnapshot | null {
    const projectDir = findGeminiProjectChatsDir(cwd);
    const root = projectDir ?? getGeminiTmpRoot();
    const current = snapshotFiles(
      root,
      (f) => path.basename(f).startsWith("session-") && f.endsWith(".json"),
      3
    );

    const changed = beforeSnapshot
      ? findNewestChangedFile(current, beforeSnapshot)
      : null;
    if (changed) {
      return this.parseSessionFile(changed);
    }

    const sorted = [...current.entries()].sort((a, b) => b[1] - a[1]);
    if (sorted.length > 0 && projectDir) {
      return this.parseSessionFile(sorted[0][0]);
    }
    return null;
  },

  listSessions(
    cwd: string,
    options?: { all?: boolean; limit?: number }
  ): SessionSummary[] {
    const limit = options?.limit ?? 15;
    const projectDir = options?.all ? null : findGeminiProjectChatsDir(cwd);
    const root = projectDir ?? getGeminiTmpRoot();
    const current = snapshotFiles(
      root,
      (f) => path.basename(f).startsWith("session-") && f.endsWith(".json"),
      3
    );
    const sorted = [...current.entries()].sort((a, b) => b[1] - a[1]);
    const results: SessionSummary[] = [];

    for (const [filePath] of sorted) {
      if (results.length >= limit) break;
      if (!options?.all && !projectDir) break;
      try {
        const snap = this.parseSessionFile(filePath);
        results.push({
          agent: "gemini",
          sessionId: snap.sessionId,
          filePath: snap.filePath,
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
      getGeminiTmpRoot(),
      (f) => path.basename(f).startsWith("session-") && f.endsWith(".json"),
      3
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
    const obj = JSON.parse(raw) as Record<string, unknown>;
    const sessionId =
      typeof obj.sessionId === "string"
        ? obj.sessionId
        : path.basename(filePath, ".json");
    const turns: TranscriptTurn[] = [];

    if (Array.isArray(obj.messages)) {
      for (const m of obj.messages) {
        if (!m || typeof m !== "object") continue;
        const msg = m as Record<string, unknown>;
        const type = msg.type;
        if (type !== "user" && type !== "gemini" && type !== "model") continue;
        const role = type === "user" ? "user" : "assistant";
        const content = extractTextContent(msg.content);
        if (!content) continue;
        turns.push({
          role,
          content,
          timestamp:
            typeof msg.timestamp === "string" ? msg.timestamp : undefined,
          agent: "gemini",
          sessionId,
        });
      }
    }

    const stat = fs.statSync(filePath);
    return {
      agent: "gemini",
      sessionId,
      filePath,
      updatedAt: stat.mtime.toISOString(),
      turns,
    };
  },

  buildLaunchArgs(options: LaunchOptions): string[] {
    const args: string[] = [...(options.extraArgs ?? [])];
    if (options.resumeSessionId) {
      args.push("--resume", options.resumeSessionId);
    }
    if (options.prompt) {
      args.push("-i", options.prompt);
    }
    return args;
  },
};
