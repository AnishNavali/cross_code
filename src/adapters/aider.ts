import fs from "node:fs";
import path from "node:path";
import type {
  AgentAdapter,
  LaunchOptions,
  SessionSnapshot,
  SessionSummary,
  TranscriptTurn,
} from "../types.js";
import { extractPreview } from "./utils.js";

const AIDER_HISTORY_FILE = ".aider.chat.history.md";

function getAiderHistoryPath(cwd: string): string {
  return path.join(path.resolve(cwd), AIDER_HISTORY_FILE);
}

export const aiderAdapter: AgentAdapter = {
  name: "aider",
  binary: "aider",
  supportsSilentHandoff: true,

  snapshotBeforeLaunch(cwd: string): Map<string, number> {
    const map = new Map<string, number>();
    const p = getAiderHistoryPath(cwd);
    if (fs.existsSync(p)) {
      map.set(p, fs.statSync(p).mtimeMs);
    }
    return map;
  },

  findLatestSession(
    cwd: string,
    beforeSnapshot?: Map<string, number>
  ): SessionSnapshot | null {
    const p = getAiderHistoryPath(cwd);
    if (!fs.existsSync(p)) return null;
    if (beforeSnapshot) {
      const prev = beforeSnapshot.get(p);
      const curr = fs.statSync(p).mtimeMs;
      if (prev !== undefined && curr <= prev) return null;
    }
    return this.parseSessionFile(p);
  },

  listSessions(
    cwd: string,
    _options?: { all?: boolean; limit?: number }
  ): SessionSummary[] {
    const p = getAiderHistoryPath(cwd);
    if (!fs.existsSync(p)) return [];
    try {
      const snap = this.parseSessionFile(p);
      return [
        {
          agent: "aider",
          sessionId: snap.sessionId,
          filePath: snap.filePath,
          cwd: snap.cwd,
          updatedAt: snap.updatedAt,
          turnCount: snap.turns.length,
          preview: extractPreview(snap.turns),
        },
      ];
    } catch {
      return [];
    }
  },

  findSessionById(cwd: string, idOrPath: string): SessionSnapshot | null {
    if (fs.existsSync(idOrPath)) {
      return this.parseSessionFile(path.resolve(idOrPath));
    }
    const p = getAiderHistoryPath(cwd);
    if (fs.existsSync(p) && ("aider-history".startsWith(idOrPath.toLowerCase()) || idOrPath === AIDER_HISTORY_FILE)) {
      return this.parseSessionFile(p);
    }
    return null;
  },

  parseSessionFile(filePath: string): SessionSnapshot {
    const raw = fs.readFileSync(filePath, "utf8");
    const lines = raw.split("\n");
    const turns: TranscriptTurn[] = [];
    let currentRole: "user" | "assistant" | null = null;
    let buffer: string[] = [];

    const flush = () => {
      if (!currentRole) return;
      const content = buffer.join("\n").trim();
      if (content) {
        turns.push({
          role: currentRole,
          content,
          agent: "aider",
          sessionId: "aider-history",
        });
      }
      buffer = [];
    };

    for (const line of lines) {
      if (line.startsWith("# aider chat started")) {
        flush();
        currentRole = null;
        continue;
      }
      if (line.startsWith("#### ")) {
        flush();
        currentRole = "user";
        buffer.push(line.slice(5));
        continue;
      }
      if (currentRole === "user" && line.trim() === "") {
        // Blank line after #### prompt transitions to assistant response
        flush();
        currentRole = "assistant";
        continue;
      }
      if (currentRole) {
        buffer.push(line);
      }
    }
    flush();

    const stat = fs.statSync(filePath);
    return {
      agent: "aider",
      sessionId: "aider-history",
      filePath,
      cwd: path.dirname(filePath),
      updatedAt: stat.mtime.toISOString(),
      turns,
    };
  },

  buildLaunchArgs(options: LaunchOptions): string[] {
    const args: string[] = [...(options.extraArgs ?? [])];
    if (options.handoffFilePath) {
      args.push("--read", options.handoffFilePath);
    }
    if (options.prompt) {
      args.push("--message", options.prompt);
    }
    return args;
  },
};
