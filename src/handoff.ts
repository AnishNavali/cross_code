import type { AgentName, TranscriptTurn } from "./types.js";

export interface HandoffFormatOptions {
  fromAgent?: AgentName;
  toAgent: AgentName;
  projectDir: string;
  turns: TranscriptTurn[];
  maxTurns?: number;
  maxChars?: number;
  gitContext?: string | null;
  note?: string;
  userPrompt?: string;
  silent?: boolean;
}

const DEFAULT_MAX_TURNS = 30;
const DEFAULT_MAX_CHARS = 48_000;

/**
 * Formats raw transcript turns into a handoff prompt that the incoming CLI
 * can immediately pick up and continue from.
 */
export function formatHandoffPrompt(opts: HandoffFormatOptions): {
  prompt: string;
  includedTurns: number;
  truncated: boolean;
} {
  const maxTurns = opts.maxTurns ?? DEFAULT_MAX_TURNS;
  const maxChars = opts.maxChars ?? DEFAULT_MAX_CHARS;

  const recent = opts.turns.slice(-maxTurns);
  const formattedBlocks: string[] = [];
  let totalChars = 0;
  let truncated = recent.length < opts.turns.length;

  // Walk backwards from most recent turn so we always keep the latest context
  for (let i = recent.length - 1; i >= 0; i--) {
    const turn = recent[i];
    const roleLabel = turn.role === "user" ? "USER" : `ASSISTANT (${turn.agent})`;
    const ts = turn.timestamp ? ` [${turn.timestamp}]` : "";
    const tools =
      turn.toolSummary && turn.toolSummary.length > 0
        ? `\n[Tools used: ${turn.toolSummary.join(", ")}]`
        : "";
    const block = `### ${roleLabel}${ts}\n${turn.content.trim()}${tools}`;

    if (totalChars + block.length > maxChars && formattedBlocks.length > 0) {
      truncated = true;
      break;
    }
    formattedBlocks.unshift(block);
    totalChars += block.length + 2;
  }

  const headerLines: string[] = [
    `[CROSS-CODE HANDOFF]`,
    `You (${opts.toAgent}) are taking over an active coding session${
      opts.fromAgent ? ` from ${opts.fromAgent}` : ""
    } in: ${opts.projectDir}`,
    `Review the verbatim conversation transcript below and continue seamlessly without re-asking settled questions.`,
  ];

  if (opts.note) {
    headerLines.push(`\n## Handoff Note from User\n${opts.note}`);
  }

  if (opts.gitContext) {
    headerLines.push(`\n## Current Git State\n\`\`\`\n${opts.gitContext}\n\`\`\``);
  }

  headerLines.push(
    `\n## Raw Transcript (${formattedBlocks.length} of ${opts.turns.length} turns${
      truncated ? ", older turns trimmed" : ""
    })\n`
  );

  const body =
    formattedBlocks.length > 0
      ? formattedBlocks.join("\n\n---\n\n")
      : "_(No prior conversation turns recorded yet.)_";

  let footer = "";
  if (opts.userPrompt) {
    footer = `\n\n---\n## Next Task\n${opts.userPrompt}`;
  } else if (!opts.silent) {
    footer = `\n\n---\nContinue from where we left off. If there is a clear pending task, proceed with it; otherwise briefly state the current status and wait for instructions.`;
  }

  return {
    prompt: `${headerLines.join("\n")}\n${body}${footer}`,
    includedTurns: formattedBlocks.length,
    truncated,
  };
}
