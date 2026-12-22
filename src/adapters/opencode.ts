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
  normalizePathForCompare,
  snapshotFiles,
} from "./utils.js";

function getOpenCodeStorageRoot(): string {
  const xdg =
    process.env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local", "share");
  return path.join(xdg, "opencode", "storage");
}

function getOpenCodeSessionsDir(): string {
  return path.join(getOpenCodeStorageRoot(), "session");
}

function loadOpenCodeMessagesForSession(sessionId: string): TranscriptTurn[] {
  const storageRoot = getOpenCodeStorageRoot();
  const msgDir = path.join(storageRoot, "message", sessionId);
  if (!fs.existsSync(msgDir)) return [];

  const msgFiles = fs
    .readdirSync(msgDir)
    .filter((f) => f.endsWith(".json"))
    .sort();

  const turns: TranscriptTurn[] = [];
  for (const file of msgFiles) {
    try {
      const msg = JSON.parse(
        fs.readFileSync(path.join(msgDir, file), "utf8")
      ) as Record<string, unknown>;
      const role = msg.role;
      if (role !== "user" && role !== "assistant") continue;
      const msgId = typeof msg.id === "string" ? msg.id : path.basename(file, ".json");

      // Parts live under storage/part/<messageId>/*.json
      const partDir = path.join(storageRoot, "part", msgId);
      const texts: string[] = [];
      const toolSummary: string[] = [];

      if (fs.existsSync(partDir)) {
        const partFiles = fs
          .readdirSync(partDir)
          .filter((f) => f.endsWith(".json"))
          .sort();
        for (const pf of partFiles) {
          try {
            const part = JSON.parse(
              fs.readFileSync(path.join(partDir, pf), "utf8")
            ) as Record<string, unknown>;
            if (part.type === "text" && typeof part.text === "string") {
              texts.push(part.text);
            } else if (part.type === "tool" && typeof part.tool === "string") {
              toolSummary.push(part.tool);
            }
          } catch {
            continue;
          }
        }
      }

      const content = texts.join("\n").trim();
      if (!content && toolSummary.length === 0) continue;

      const time = msg.time as { created?: number } | undefined;
      turns.push({
        role,
        content: content || "(tool call)",
        timestamp:
          typeof time?.created === "number"
            ? new Date(time.created).toISOString()
            : undefined,
        agent: "opencode",
        sessionId,
        toolSummary: toolSummary.length > 0 ? toolSummary : undefined,
      });
    } catch {
      continue;
    }
  }
  return turns;
}

export const opencodeAdapter: AgentAdapter = {
  name: "opencode",
  binary: "opencode",

  snapshotBeforeLaunch(_cwd: string): Map<string, number> {
    return snapshotFiles(
      getOpenCodeSessionsDir(),
      (f) => f.endsWith(".json"),
      3
    );
  },

  findLatestSession(
    cwd: string,
    beforeSnapshot?: Map<string, number>
  ): SessionSnapshot | null {
    const current = snapshotFiles(
      getOpenCodeSessionsDir(),
      (f) => f.endsWith(".json"),
      3
    );

    const changed = beforeSnapshot
      ? findNewestChangedFile(current, beforeSnapshot)
      : null;
    if (changed) {
      return this.parseSessionFile(changed);
    }

    const sorted = [...current.entries()].sort((a, b) => b[1] - a[1]);
    const targetNorm = normalizePathForCompare(cwd);

    for (const [filePath] of sorted.slice(0, 60)) {
      try {
        const snap = this.parseSessionFile(filePath);
        if (snap.cwd && normalizePathForCompare(snap.cwd) === targetNorm) {
          return snap;
        }
      } catch {
        continue;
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
      getOpenCodeSessionsDir(),
      (f) => f.endsWith(".json"),
      3
    );
    const sorted = [...current.entries()].sort((a, b) => b[1] - a[1]);
    const targetNorm = normalizePathForCompare(cwd);
    const results: SessionSummary[] = [];

    for (const [filePath] of sorted.slice(0, 100)) {
      if (results.length >= limit) break;
      try {
        const snap = this.parseSessionFile(filePath);
        if (
          !options?.all &&
          (!snap.cwd || normalizePathForCompare(snap.cwd) !== targetNorm)
        ) {
          continue;
        }
        results.push({
          agent: "opencode",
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
      getOpenCodeSessionsDir(),
      (f) => f.endsWith(".json"),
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
      typeof obj.id === "string" ? obj.id : path.basename(filePath, ".json");
    const cwd =
      typeof obj.directory === "string"
        ? obj.directory
        : typeof obj.cwd === "string"
          ? obj.cwd
          : undefined;

    // Support both OpenCode's split storage (session + message/part) and inline messages array
    let turns: TranscriptTurn[] = [];
    if (Array.isArray(obj.messages)) {
      for (const m of obj.messages) {
        if (!m || typeof m !== "object") continue;
        const msg = m as Record<string, unknown>;
        if (msg.role !== "user" && msg.role !== "assistant") continue;
        if (typeof msg.content !== "string" || !msg.content.trim()) continue;
        turns.push({
          role: msg.role,
          content: msg.content.trim(),
          timestamp:
            typeof msg.timestamp === "string" ? msg.timestamp : undefined,
          agent: "opencode",
          sessionId,
        });
      }
    } else {
      turns = loadOpenCodeMessagesForSession(sessionId);
    }

    const stat = fs.statSync(filePath);
    return {
      agent: "opencode",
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
      args.push("-s", options.resumeSessionId);
    }
    if (options.prompt) {
      args.push("--prompt", options.prompt);
    }
    return args;
  },
};
