import type { AgentAdapter, AgentName } from "../types.js";
import { agyAdapter } from "./agy.js";
import { aiderAdapter } from "./aider.js";
import { claudeAdapter } from "./claude.js";
import { codexAdapter } from "./codex.js";
import { geminiAdapter } from "./gemini.js";
import { opencodeAdapter } from "./opencode.js";
import { piAdapter } from "./pi.js";

export const ADAPTERS: Record<AgentName, AgentAdapter> = {
  pi: piAdapter,
  codex: codexAdapter,
  agy: agyAdapter,
  claude: claudeAdapter,
  opencode: opencodeAdapter,
  gemini: geminiAdapter,
  aider: aiderAdapter,
};

export function getAdapter(agent: AgentName): AgentAdapter {
  return ADAPTERS[agent];
}
