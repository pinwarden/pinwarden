import type { ParseError, ParseResult } from "./types.js";

function offsetToLineCol(text: string, offset: number): { line: number; column: number } {
  const clamped = Math.max(0, Math.min(offset, text.length));
  let line = 1;
  let lastNewline = -1;
  for (let i = 0; i < clamped; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
      lastNewline = i;
    }
  }
  return { line, column: clamped - lastNewline };
}

function extractLocation(content: string, message: string): { line?: number; column?: number } {
  const lineColMatch = /line\s+(\d+)\s+column\s+(\d+)/i.exec(message);
  if (lineColMatch?.[1] && lineColMatch[2]) {
    return {
      line: Number.parseInt(lineColMatch[1], 10),
      column: Number.parseInt(lineColMatch[2], 10),
    };
  }

  const posMatch = /position\s+(\d+)/i.exec(message);
  if (posMatch?.[1]) {
    return offsetToLineCol(content, Number.parseInt(posMatch[1], 10));
  }

  return {};
}

/**
 * Parses strict JSON without throwing on malformed input.
 * Error messages avoid echoing raw input snippets so secret values cannot leak.
 */
export function parseStrictJson<T = unknown>(content: string, file: string): ParseResult<T> {
  const clean = content.replace(/^\uFEFF/, "");
  try {
    const value = JSON.parse(clean) as T;
    return { ok: true, value };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : "Invalid JSON";
    const loc = extractLocation(clean, rawMsg);
    const error: ParseError = {
      file,
      message: "Invalid JSON syntax",
      ...(loc.line !== undefined ? { line: loc.line } : {}),
      ...(loc.column !== undefined ? { column: loc.column } : {}),
    };
    return { ok: false, error };
  }
}
