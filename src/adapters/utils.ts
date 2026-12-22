import fs from "node:fs";
import path from "node:path";

/**
 * Recursively collect files matching a predicate, returning a map of
 * absolutePath -> mtimeMs.
 */
export function snapshotFiles(
  rootDir: string,
  predicate: (filePath: string) => boolean,
  maxDepth = 5
): Map<string, number> {
  const result = new Map<string, number>();
  if (!fs.existsSync(rootDir)) return result;

  function walk(dir: string, depth: number) {
    if (depth > maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile() && predicate(full)) {
        try {
          const st = fs.statSync(full);
          result.set(full, st.mtimeMs);
        } catch {
          // ignore race
        }
      }
    }
  }

  walk(rootDir, 0);
  return result;
}

/**
 * Find the most recently modified file that was either newly created or
 * updated compared to `beforeSnapshot`.
 */
export function findNewestChangedFile(
  current: Map<string, number>,
  before?: Map<string, number>
): string | null {
  let bestPath: string | null = null;
  let bestMtime = 0;

  for (const [filePath, mtime] of current.entries()) {
    if (before) {
      const prev = before.get(filePath);
      if (prev !== undefined && mtime <= prev) {
        continue;
      }
    }
    if (mtime > bestMtime) {
      bestMtime = mtime;
      bestPath = filePath;
    }
  }

  return bestPath;
}

/**
 * Extract plain text from either a string or an array of content blocks
 * (OpenAI / Anthropic / Pi message content format).
 */
export function extractTextContent(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (typeof block === "string") {
      parts.push(block);
    } else if (block && typeof block === "object") {
      const b = block as Record<string, unknown>;
      if (
        (b.type === "text" ||
          b.type === "input_text" ||
          b.type === "output_text") &&
        typeof b.text === "string"
      ) {
        parts.push(b.text);
      }
    }
  }
  return parts.join("\n").trim();
}

export function normalizePathForCompare(p: string): string {
  const resolved = path.resolve(p).replace(/\/+$/, "");
  return process.platform === "darwin" ? resolved.toLowerCase() : resolved;
}

export function extractPreview(
  turns: Array<{ role: string; content: string }>,
  maxLen = 72
): string {
  const firstUser = turns.find((t) => t.role === "user") ?? turns[0];
  if (!firstUser) return "(empty)";
  const singleLine = firstUser.content.replace(/\s+/g, " ").trim();
  return singleLine.length > maxLen
    ? singleLine.slice(0, maxLen - 1) + "…"
    : singleLine;
}
