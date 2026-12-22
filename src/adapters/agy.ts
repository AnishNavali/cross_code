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
  findNewestChangedFile,
  snapshotFiles,
} from "./utils.js";

function getAgyBrainRoot(): string {
  return path.join(os.homedir(), ".gemini", "antigravity-cli", "brain");
}

function stripUserRequestTags(content: string): string {
  const match = content.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  return (match ? match[1] : content).trim();
}

export const agyAdapter: AgentAdapter = {
  name: "agy",
  binary: "agy",

  snapshotBeforeLaunch(_cwd: string): Map<string, number> {
    return snapshotFiles(
      getAgyBrainRoot(),
      (f) => f.endsWith("transcript.jsonl"),
      4
    );
  },

  findLatestSession(
    cwd: string,
    beforeSnapshot?: Map<string, number>
  ): SessionSnapshot | null {
    const current = snapshotFiles(
      getAgyBrainRoot(),
      (f) => f.endsWith("transcript.jsonl"),
      4
    );

    const changed = beforeSnapshot
      ? findNewestChangedFile(current, beforeSnapshot)
      : null;
    if (changed) {
      return this.parseSessionFile(changed);
    }

    // Search most recent transcripts for one mentioning this project directory
    const sorted = [...current.entries()].sort((a, b) => b[1] - a[1]);
    const resolved = path.resolve(cwd);
    const basename = path.basename(resolved);

    for (const [filePath] of sorted.slice(0, 25)) {
      try {
        const sample = fs.readFileSync(filePath, "utf8").slice(0, 32_768);
        if (sample.includes(resolved) || sample.includes(basename)) {
          return this.parseSessionFile(filePath);
        }
      } catch {
        continue;
      }
    }

    // Fallback to most recent transcript if none matched by path
    if (sorted.length > 0) {
      return this.parseSessionFile(sorted[0][0]);
    }
    return null;
  },

  listSessions(
    cwd: string,
    options?: { all?: boolean; limit?: number }
  ): SessionSummary[] {
    const limit = options?.limit ?? 15;
    const current = snapshotFiles(
      getAgyBrainRoot(),
      (f) => f.endsWith("transcript.jsonl"),
      4
    );
    const sorted = [...current.entries()].sort((a, b) => b[1] - a[1]);
    const resolved = path.resolve(cwd);
    const basename = path.basename(resolved);
    const results: SessionSummary[] = [];

    for (const [filePath] of sorted.slice(0, 60)) {
      if (results.length >= limit) break;
      try {
        if (!options?.all) {
          const sample = fs.readFileSync(filePath, "utf8").slice(0, 32_768);
          if (!sample.includes(resolved) && !sample.includes(basename)) {
            continue;
          }
        }
        const snap = this.parseSessionFile(filePath);
        results.push({
          agent: "agy",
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
      getAgyBrainRoot(),
      (f) => f.endsWith("transcript.jsonl"),
      4
    );
    const needle = idOrPath.toLowerCase();
    for (const filePath of all.keys()) {
      if (filePath.toLowerCase().includes(needle)) {
        return this.parseSessionFile(filePath);
      }
    }
    return null;
  },

  parseSessionFile(filePath: string): SessionSnapshot {
    const raw = fs.readFileSync(filePath, "utf8");
    const lines = raw.split("\n").filter(Boolean);
    // Path is .../<conversation-id>/.system_generated/logs/transcript.jsonl
    const parts = filePath.split(path.sep);
    const brainIdx = parts.lastIndexOf("brain");
    const sessionId =
      brainIdx >= 0 && parts[brainIdx + 1]
        ? parts[brainIdx + 1]
        : path.basename(path.dirname(filePath));

    const turns: TranscriptTurn[] = [];

    for (const line of lines) {
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }

      if (obj.type === "USER_INPUT" && typeof obj.content === "string") {
        const text = stripUserRequestTags(obj.content);
        if (!text) continue;
        turns.push({
          role: "user",
          content: text,
          timestamp:
            typeof obj.created_at === "string" ? obj.created_at : undefined,
          agent: "agy",
          sessionId,
        });
        continue;
      }

      if (obj.type === "PLANNER_RESPONSE") {
        const text =
          typeof obj.response === "string"
            ? obj.response.trim()
            : typeof obj.content === "string"
              ? obj.content.trim()
              : "";

        const toolSummary: string[] = [];
        if (Array.isArray(obj.tool_calls)) {
          for (const tc of obj.tool_calls) {
            if (tc && typeof tc === "object") {
              const name = (tc as Record<string, unknown>).name;
              if (typeof name === "string") toolSummary.push(name);
            }
          }
        }

        if (!text && toolSummary.length === 0) continue;

        turns.push({
          role: "assistant",
          content: text || "(tool execution)",
          timestamp:
            typeof obj.created_at === "string" ? obj.created_at : undefined,
          agent: "agy",
          sessionId,
          toolSummary: toolSummary.length > 0 ? toolSummary : undefined,
        });
      }
    }

    const stat = fs.statSync(filePath);
    return {
      agent: "agy",
      sessionId,
      filePath,
      updatedAt: stat.mtime.toISOString(),
      turns,
    };
  },

  buildLaunchArgs(options: LaunchOptions): string[] {
    const args: string[] = [...(options.extraArgs ?? [])];
    if (options.resumeSessionId) {
      args.push("-r", options.resumeSessionId);
    }
    if (options.prompt) {
      args.push("-i", options.prompt);
    }
    return args;
  },
};
