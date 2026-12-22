import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { piAdapter, encodePiProjectDir } from "../adapters/pi.js";
import { codexAdapter } from "../adapters/codex.js";
import { agyAdapter } from "../adapters/agy.js";
import { claudeAdapter, encodeClaudeProjectDir } from "../adapters/claude.js";
import { opencodeAdapter } from "../adapters/opencode.js";
import { geminiAdapter } from "../adapters/gemini.js";
import { aiderAdapter } from "../adapters/aider.js";
import { formatHandoffPrompt } from "../handoff.js";

function writeTempJsonl(name: string, lines: unknown[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xc-test-"));
  const filePath = path.join(dir, name);
  fs.writeFileSync(
    filePath,
    lines.map((l) => JSON.stringify(l)).join("\n") + "\n",
    "utf8"
  );
  return filePath;
}

describe("piAdapter", () => {
  it("encodes project paths like pi does", () => {
    assert.equal(
      encodePiProjectDir("/Users/alice/code/my-app"),
      "--Users-alice-code-my-app--"
    );
  });

  it("parses pi JSONL session turns", () => {
    const file = writeTempJsonl("pi.jsonl", [
      { type: "session", id: "pi-123", cwd: "/tmp/proj", timestamp: "2026-12-22T00:00:00Z" },
      {
        type: "message",
        timestamp: "2026-12-22T00:01:00Z",
        message: { role: "user", content: "Fix the auth bug" },
      },
      {
        type: "message",
        timestamp: "2026-12-22T00:02:00Z",
        message: {
          role: "assistant",
          content: [
            { type: "text", text: "I updated src/auth.ts." },
            { type: "toolCall", name: "edit" },
          ],
        },
      },
    ]);

    const snap = piAdapter.parseSessionFile(file);
    assert.equal(snap.sessionId, "pi-123");
    assert.equal(snap.cwd, "/tmp/proj");
    assert.equal(snap.turns.length, 2);
    assert.equal(snap.turns[0].role, "user");
    assert.equal(snap.turns[0].content, "Fix the auth bug");
    assert.equal(snap.turns[1].role, "assistant");
    assert.equal(snap.turns[1].content, "I updated src/auth.ts.");
    assert.deepEqual(snap.turns[1].toolSummary, ["edit"]);
  });
});

describe("codexAdapter", () => {
  it("parses codex rollout JSONL and skips boilerplate wrapper messages", () => {
    const file = writeTempJsonl("codex.jsonl", [
      {
        type: "session_meta",
        payload: { session_id: "cx-456", cwd: "/tmp/proj" },
      },
      {
        type: "response_item",
        timestamp: "2026-12-22T00:01:00Z",
        payload: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "<environment_context>ignored</environment_context>" }],
        },
      },
      {
        type: "response_item",
        timestamp: "2026-12-22T00:02:00Z",
        payload: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "Add pagination to /users" }],
        },
      },
      {
        type: "response_item",
        timestamp: "2026-12-22T00:03:00Z",
        payload: {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "Added limit/offset pagination." }],
        },
      },
    ]);

    const snap = codexAdapter.parseSessionFile(file);
    assert.equal(snap.sessionId, "cx-456");
    assert.equal(snap.cwd, "/tmp/proj");
    assert.equal(snap.turns.length, 2);
    assert.equal(snap.turns[0].content, "Add pagination to /users");
    assert.equal(snap.turns[1].content, "Added limit/offset pagination.");
  });
});

describe("agyAdapter", () => {
  it("parses agy transcript.jsonl and strips USER_REQUEST tags", () => {
    const file = writeTempJsonl("transcript.jsonl", [
      {
        type: "USER_INPUT",
        created_at: "2026-12-22T00:01:00Z",
        content: "<USER_REQUEST>\nRefactor the router\n</USER_REQUEST>",
      },
      {
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-22T00:02:00Z",
        response: "Router refactored into modular handlers.",
        tool_calls: [{ name: "edit_file" }],
      },
    ]);

    const snap = agyAdapter.parseSessionFile(file);
    assert.equal(snap.turns.length, 2);
    assert.equal(snap.turns[0].role, "user");
    assert.equal(snap.turns[0].content, "Refactor the router");
    assert.equal(snap.turns[1].role, "assistant");
    assert.equal(snap.turns[1].content, "Router refactored into modular handlers.");
    assert.deepEqual(snap.turns[1].toolSummary, ["edit_file"]);
  });
});

describe("formatHandoffPrompt", () => {
  it("formats raw turns and respects maxChars budget", () => {
    const res = formatHandoffPrompt({
      fromAgent: "codex",
      toAgent: "agy",
      projectDir: "/tmp/proj",
      turns: [
        { role: "user", content: "First message", agent: "codex" },
        { role: "assistant", content: "First reply", agent: "codex" },
        { role: "user", content: "Latest task", agent: "codex" },
      ],
      note: "Hit rate limit on codex, continue tests",
    });

    assert.equal(res.includedTurns, 3);
    assert.equal(res.truncated, false);
    assert.match(res.prompt, /CROSS-CODE HANDOFF/);
    assert.match(res.prompt, /Hit rate limit on codex, continue tests/);
    assert.match(res.prompt, /Latest task/);
  });
});

describe("resumeSessionId launch args", () => {
  it("builds resume and silent handoff args for all adapters", () => {
    assert.deepEqual(
      piAdapter.buildLaunchArgs({
        cwd: "/tmp/proj",
        resumeSessionId: "pi-123",
        handoffFilePath: "/tmp/proj/.crosscode/handoff.md",
      }),
      ["--session", "pi-123", "--append-system-prompt", "/tmp/proj/.crosscode/handoff.md"]
    );

    assert.deepEqual(
      codexAdapter.buildLaunchArgs({
        cwd: "/tmp/proj",
        resumeSessionId: "cx-456",
        prompt: "Continue work",
      }),
      ["resume", "cx-456", "Continue work"]
    );

    assert.deepEqual(
      agyAdapter.buildLaunchArgs({
        cwd: "/tmp/proj",
        resumeSessionId: "agy-789",
        prompt: "Continue work",
      }),
      ["-r", "agy-789", "-i", "Continue work"]
    );

    assert.deepEqual(
      claudeAdapter.buildLaunchArgs({
        cwd: "/tmp/proj",
        resumeSessionId: "cl-111",
        handoffContent: "handoff text",
      }),
      ["--resume", "cl-111", "--append-system-prompt", "handoff text"]
    );

    assert.deepEqual(
      aiderAdapter.buildLaunchArgs({
        cwd: "/tmp/proj",
        handoffFilePath: "/tmp/proj/.crosscode/handoff.md",
      }),
      ["--read", "/tmp/proj/.crosscode/handoff.md"]
    );

    assert.deepEqual(
      opencodeAdapter.buildLaunchArgs({
        cwd: "/tmp/proj",
        resumeSessionId: "oc-222",
        prompt: "Continue work",
      }),
      ["-s", "oc-222", "--prompt", "Continue work"]
    );

    assert.deepEqual(
      geminiAdapter.buildLaunchArgs({
        cwd: "/tmp/proj",
        resumeSessionId: "gm-333",
        prompt: "Continue work",
      }),
      ["--resume", "gm-333", "-i", "Continue work"]
    );
  });
});

describe("claude, opencode, gemini, and aider parsers", () => {
  it("parses Claude Code JSONL session", () => {
    assert.equal(encodeClaudeProjectDir("/Users/alice/app"), "-Users-alice-app");
    const file = writeTempJsonl("claude.jsonl", [
      {
        type: "user",
        sessionId: "cl-1",
        cwd: "/tmp/proj",
        timestamp: "2026-12-22T00:01:00Z",
        message: { role: "user", content: "Write a parser" },
      },
      {
        type: "assistant",
        sessionId: "cl-1",
        cwd: "/tmp/proj",
        timestamp: "2026-12-22T00:02:00Z",
        message: {
          role: "assistant",
          content: [
            { type: "text", text: "Done writing parser." },
            { type: "tool_use", name: "Edit" },
          ],
        },
      },
    ]);
    const snap = claudeAdapter.parseSessionFile(file);
    assert.equal(snap.sessionId, "cl-1");
    assert.equal(snap.turns.length, 2);
    assert.deepEqual(snap.turns[1].toolSummary, ["Edit"]);
  });

  it("parses Gemini CLI JSON session", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xc-gemini-"));
    const file = path.join(dir, "session-1.json");
    fs.writeFileSync(
      file,
      JSON.stringify({
        sessionId: "gm-1",
        messages: [
          { type: "user", content: "Fix tests", timestamp: "2026-12-22T00:01:00Z" },
          { type: "gemini", content: "Tests fixed.", timestamp: "2026-12-22T00:02:00Z" },
        ],
      }),
      "utf8"
    );
    const snap = geminiAdapter.parseSessionFile(file);
    assert.equal(snap.sessionId, "gm-1");
    assert.equal(snap.turns.length, 2);
    assert.equal(snap.turns[1].content, "Tests fixed.");
  });

  it("parses Aider markdown chat history", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xc-aider-"));
    const file = path.join(dir, ".aider.chat.history.md");
    fs.writeFileSync(
      file,
      [
        "# aider chat started at 2026-12-22",
        "#### Add dark mode",
        "",
        "I added dark mode CSS variables.",
      ].join("\n"),
      "utf8"
    );
    const snap = aiderAdapter.parseSessionFile(file);
    assert.equal(snap.turns.length, 2);
    assert.equal(snap.turns[0].content, "Add dark mode");
    assert.equal(snap.turns[1].content, "I added dark mode CSS variables.");
  });

  it("parses OpenCode JSON session with inline messages", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xc-oc-"));
    const file = path.join(dir, "ses_123.json");
    fs.writeFileSync(
      file,
      JSON.stringify({
        id: "ses_123",
        directory: "/tmp/proj",
        messages: [
          { role: "user", content: "Optimize SQL query" },
          { role: "assistant", content: "Added composite index." },
        ],
      }),
      "utf8"
    );
    const snap = opencodeAdapter.parseSessionFile(file);
    assert.equal(snap.sessionId, "ses_123");
    assert.equal(snap.cwd, "/tmp/proj");
    assert.equal(snap.turns.length, 2);
  });
});
