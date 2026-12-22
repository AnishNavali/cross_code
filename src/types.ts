export type AgentName =
  | "pi"
  | "codex"
  | "agy"
  | "claude"
  | "opencode"
  | "gemini"
  | "aider";

export const VALID_AGENTS: readonly AgentName[] = [
  "pi",
  "codex",
  "agy",
  "claude",
  "opencode",
  "gemini",
  "aider",
] as const;

export function isValidAgent(value: string): value is AgentName {
  return (VALID_AGENTS as readonly string[]).includes(value);
}

export function normalizeAgentName(value: string): AgentName {
  const lower = value.trim().toLowerCase();
  if (lower === "antigravity" || lower === "agy") return "agy";
  if (lower === "claude" || lower === "claude-code" || lower === "cc") return "claude";
  if (lower === "opencode" || lower === "oc") return "opencode";
  if (lower === "gemini" || lower === "gemini-cli") return "gemini";
  if (lower === "aider") return "aider";
  if (lower === "pi") return "pi";
  if (lower === "codex") return "codex";
  throw new Error(
    `Unknown agent "${value}". Expected one of: pi, codex, agy, claude, opencode, gemini, aider.`
  );
}

export interface TranscriptTurn {
  role: "user" | "assistant";
  content: string;
  timestamp?: string;
  agent: AgentName;
  sessionId?: string;
  toolSummary?: string[];
}

export interface SessionSnapshot {
  agent: AgentName;
  sessionId: string;
  filePath: string;
  cwd?: string;
  updatedAt: string;
  turns: TranscriptTurn[];
}

export interface ProjectState {
  version: 1;
  projectDir: string;
  activeAgent?: AgentName;
  lastUpdatedAt: string;
  lastSessions: Partial<
    Record<
      AgentName,
      {
        sessionId: string;
        filePath: string;
        capturedAt: string;
        turnCount: number;
      }
    >
  >;
  history: Array<{
    from?: AgentName;
    to: AgentName;
    timestamp: string;
    turnsTransferred: number;
    note?: string;
  }>;
}

export interface SessionSummary {
  agent: AgentName;
  sessionId: string;
  filePath: string;
  cwd?: string;
  updatedAt: string;
  turnCount: number;
  preview: string;
}

export interface LaunchOptions {
  cwd: string;
  prompt?: string;
  handoffFilePath?: string;
  handoffContent?: string;
  resumeSessionId?: string;
  extraArgs?: string[];
}

export interface AgentAdapter {
  readonly name: AgentName;
  readonly binary: string;
  /**
   * True when this CLI can load the handoff context silently (e.g. via
   * --append-system-prompt or --read) without burning an initial turn.
   */
  readonly supportsSilentHandoff?: boolean;
  /**
   * Snapshot existing session files before launching the agent,
   * so we can detect newly created or updated sessions on exit.
   */
  snapshotBeforeLaunch(cwd: string): Map<string, number>;
  /**
   * Find the most recent session file for this project (or newly updated since snapshot).
   */
  findLatestSession(
    cwd: string,
    beforeSnapshot?: Map<string, number>
  ): SessionSnapshot | null;
  /**
   * List previous sessions for this project (or all projects when `all` is true).
   */
  listSessions(cwd: string, options?: { all?: boolean; limit?: number }): SessionSummary[];
  /**
   * Find a specific previous session by full/partial ID or file path.
   */
  findSessionById(cwd: string, idOrPath: string): SessionSnapshot | null;
  /**
   * Parse a specific session JSONL file into canonical TranscriptTurns.
   */
  parseSessionFile(filePath: string): SessionSnapshot;
  /**
   * Build CLI arguments to launch this agent interactively with an optional handoff prompt.
   */
  buildLaunchArgs(options: LaunchOptions): string[];
}
