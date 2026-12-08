import type { ParseError, ParseResult } from "./types.js";

class TomlSyntaxError extends Error {
  readonly line: number;

  constructor(message: string, line: number) {
    super(message);
    this.line = line;
  }
}

function isBareKeyChar(ch: string): boolean {
  return (
    (ch >= "a" && ch <= "z") ||
    (ch >= "A" && ch <= "Z") ||
    (ch >= "0" && ch <= "9") ||
    ch === "_" ||
    ch === "-"
  );
}

class TomlParser {
  private pos = 0;
  private line = 1;
  private readonly root: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  private readonly arrayTables = new Set<string>();
  private readonly definedTables = new Set<string>();
  private currentTable: Record<string, unknown> = this.root;

  constructor(private readonly input: string) {}

  parse(): Record<string, unknown> {
    while (!this.isEof()) {
      this.skipLineWhitespaceAndComments();
      if (this.isEof()) {
        break;
      }
      if (this.consumeNewline()) {
        continue;
      }

      if (this.peek() === "[") {
        this.parseHeader();
      } else {
        this.parseAssignment(this.currentTable);
      }

      this.skipHorizontalWhitespace();
      if (this.peek() === "#") {
        this.skipComment();
      }
      if (!this.isEof() && !this.consumeNewline()) {
        this.fail("Unexpected trailing tokens on line");
      }
    }

    return this.root;
  }

  private isEof(): boolean {
    return this.pos >= this.input.length;
  }

  private peek(offset = 0): string {
    return this.input[this.pos + offset] ?? "";
  }

  private advance(): string {
    const ch = this.input[this.pos] ?? "";
    this.pos++;
    if (ch === "\n") {
      this.line++;
    }
    return ch;
  }

  private fail(message: string): never {
    throw new TomlSyntaxError(message, this.line);
  }

  private skipHorizontalWhitespace(): void {
    while (!this.isEof()) {
      const ch = this.peek();
      if (ch === " " || ch === "\t") {
        this.advance();
      } else {
        break;
      }
    }
  }

  private skipComment(): void {
    while (!this.isEof() && this.peek() !== "\n" && this.peek() !== "\r") {
      this.advance();
    }
  }

  private consumeNewline(): boolean {
    if (this.peek() === "\r" && this.peek(1) === "\n") {
      this.advance();
      this.advance();
      return true;
    }
    if (this.peek() === "\n") {
      this.advance();
      return true;
    }
    return false;
  }

  private skipLineWhitespaceAndComments(): void {
    while (!this.isEof()) {
      this.skipHorizontalWhitespace();
      if (this.peek() === "#") {
        this.skipComment();
      }
      if (this.peek() === "\r" || this.peek() === "\n") {
        this.consumeNewline();
        continue;
      }
      break;
    }
  }

  private parseHeader(): void {
    const isArrayTable = this.peek(1) === "[";
    this.advance(); // '['
    if (isArrayTable) {
      this.advance(); // second '['
    }

    this.skipHorizontalWhitespace();
    const pathParts = this.parseKeyPath();
    this.skipHorizontalWhitespace();

    if (isArrayTable) {
      if (this.peek() !== "]" || this.peek(1) !== "]") {
        this.fail("Expected ']]' to close array-of-tables header");
      }
      this.advance();
      this.advance();
      this.currentTable = this.enterArrayTable(pathParts);
      return;
    }

    if (this.peek() !== "]") {
      this.fail("Expected ']' to close table header");
    }
    this.advance();
    this.currentTable = this.enterTable(pathParts);
  }

  private enterTable(parts: string[]): Record<string, unknown> {
    const fullPath = parts.join(".");
    if (this.definedTables.has(fullPath) || this.arrayTables.has(fullPath)) {
      this.fail(`Duplicate table "${fullPath}"`);
    }

    let cursor = this.root;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (part === undefined) continue;
      const existing = Object.hasOwn(cursor, part) ? cursor[part] : undefined;
      if (existing === undefined) {
        const next: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
        cursor[part] = next;
        cursor = next;
      } else if (Array.isArray(existing)) {
        const last = existing[existing.length - 1];
        if (!last || typeof last !== "object" || Array.isArray(last)) {
          this.fail(`Cannot open subtable under "${part}"`);
        }
        cursor = last as Record<string, unknown>;
      } else if (typeof existing === "object" && existing !== null) {
        cursor = existing as Record<string, unknown>;
      } else {
        this.fail(`Key "${part}" is already defined as a non-table value`);
      }
    }

    this.definedTables.add(fullPath);
    return cursor;
  }

  private enterArrayTable(parts: string[]): Record<string, unknown> {
    const fullPath = parts.join(".");
    if (this.definedTables.has(fullPath)) {
      this.fail(`Cannot redefine table "${fullPath}" as array-of-tables`);
    }

    let cursor = this.root;
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i];
      if (part === undefined) continue;
      const existing = Object.hasOwn(cursor, part) ? cursor[part] : undefined;
      if (existing === undefined) {
        const next: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
        cursor[part] = next;
        cursor = next;
      } else if (Array.isArray(existing)) {
        const last = existing[existing.length - 1];
        if (!last || typeof last !== "object" || Array.isArray(last)) {
          this.fail(`Cannot navigate array-of-tables "${part}"`);
        }
        cursor = last as Record<string, unknown>;
      } else if (typeof existing === "object" && existing !== null) {
        cursor = existing as Record<string, unknown>;
      } else {
        this.fail(`Key "${part}" is not a table`);
      }
    }

    const leaf = parts[parts.length - 1] ?? "";
    const existingLeaf = Object.hasOwn(cursor, leaf) ? cursor[leaf] : undefined;
    let arr: unknown[];
    if (existingLeaf === undefined) {
      arr = [];
      cursor[leaf] = arr;
    } else if (Array.isArray(existingLeaf) && this.arrayTables.has(fullPath)) {
      arr = existingLeaf;
    } else {
      this.fail(`Cannot append array-of-tables to "${fullPath}"`);
    }

    const entry: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    arr.push(entry);
    this.arrayTables.add(fullPath);
    return entry;
  }

  private parseAssignment(target: Record<string, unknown>): void {
    const parts = this.parseKeyPath();
    this.skipHorizontalWhitespace();
    if (this.peek() !== "=") {
      this.fail("Expected '=' after key");
    }
    this.advance();
    this.skipHorizontalWhitespace();
    const value = this.parseValue();

    let cursor = target;
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i];
      if (part === undefined) continue;
      const existing = Object.hasOwn(cursor, part) ? cursor[part] : undefined;
      if (existing === undefined) {
        const next: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
        cursor[part] = next;
        cursor = next;
      } else if (typeof existing === "object" && existing !== null && !Array.isArray(existing)) {
        cursor = existing as Record<string, unknown>;
      } else {
        this.fail(`Key "${part}" is not a table`);
      }
    }

    const leaf = parts[parts.length - 1] ?? "";
    if (Object.hasOwn(cursor, leaf)) {
      this.fail(`Duplicate key "${parts.join(".")}"`);
    }
    cursor[leaf] = value;
  }

  private parseKeyPath(): string[] {
    const parts: string[] = [];
    parts.push(this.parseKeySegment());
    while (true) {
      this.skipHorizontalWhitespace();
      if (this.peek() !== ".") {
        break;
      }
      this.advance();
      this.skipHorizontalWhitespace();
      parts.push(this.parseKeySegment());
    }
    return parts;
  }

  private parseKeySegment(): string {
    const ch = this.peek();
    if (ch === '"') {
      return this.parseBasicString();
    }
    if (ch === "'") {
      return this.parseLiteralString();
    }
    let key = "";
    while (!this.isEof() && isBareKeyChar(this.peek())) {
      key += this.advance();
    }
    if (key === "") {
      this.fail("Expected TOML key");
    }
    return key;
  }

  private parseValue(): unknown {
    const ch = this.peek();
    if (ch === '"') {
      if (this.peek(1) === '"' && this.peek(2) === '"') {
        this.fail("Unsupported multiline basic string in TOML subset");
      }
      return this.parseBasicString();
    }
    if (ch === "'") {
      if (this.peek(1) === "'" && this.peek(2) === "'") {
        this.fail("Unsupported multiline literal string in TOML subset");
      }
      return this.parseLiteralString();
    }
    if (ch === "[") {
      return this.parseArray();
    }
    if (ch === "{") {
      return this.parseInlineTable();
    }
    if (this.input.startsWith("true", this.pos) && this.isValueBoundary(4)) {
      for (let i = 0; i < 4; i++) this.advance();
      return true;
    }
    if (this.input.startsWith("false", this.pos) && this.isValueBoundary(5)) {
      for (let i = 0; i < 5; i++) this.advance();
      return false;
    }
    if (ch === "+" || ch === "-" || (ch >= "0" && ch <= "9")) {
      return this.parseNumberOrRejectUnsupported();
    }

    this.fail("Unsupported or invalid TOML value");
  }

  private isValueBoundary(offset: number): boolean {
    const next = this.peek(offset);
    return (
      next === "" ||
      next === " " ||
      next === "\t" ||
      next === "\r" ||
      next === "\n" ||
      next === "," ||
      next === "]" ||
      next === "}" ||
      next === "#"
    );
  }

  private parseBasicString(): string {
    const startLine = this.line;
    this.advance(); // '"'
    let out = "";
    while (!this.isEof()) {
      const ch = this.advance();
      if (ch === '"') {
        return out;
      }
      if (ch === "\n" || ch === "\r") {
        throw new TomlSyntaxError("Unterminated string", startLine);
      }
      if (ch === "\\") {
        if (this.isEof()) {
          throw new TomlSyntaxError("Unterminated escape sequence", startLine);
        }
        const esc = this.advance();
        switch (esc) {
          case '"':
          case "\\":
            out += esc;
            break;
          case "n":
            out += "\n";
            break;
          case "r":
            out += "\r";
            break;
          case "t":
            out += "\t";
            break;
          case "b":
            out += "\b";
            break;
          case "f":
            out += "\f";
            break;
          case "u": {
            const hex = this.input.slice(this.pos, this.pos + 4);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
              this.fail("Invalid unicode escape");
            }
            for (let i = 0; i < 4; i++) this.advance();
            out += String.fromCharCode(Number.parseInt(hex, 16));
            break;
          }
          default:
            this.fail("Unsupported escape sequence in TOML string");
        }
        continue;
      }
      out += ch;
    }
    throw new TomlSyntaxError("Unterminated string", startLine);
  }

  private parseLiteralString(): string {
    const startLine = this.line;
    this.advance(); // "'"
    let out = "";
    while (!this.isEof()) {
      const ch = this.advance();
      if (ch === "'") {
        return out;
      }
      if (ch === "\n" || ch === "\r") {
        throw new TomlSyntaxError("Unterminated literal string", startLine);
      }
      out += ch;
    }
    throw new TomlSyntaxError("Unterminated literal string", startLine);
  }

  private parseArray(): unknown[] {
    const startLine = this.line;
    this.advance(); // '['
    const arr: unknown[] = [];

    while (!this.isEof()) {
      this.skipLineWhitespaceAndComments();
      if (this.peek() === "]") {
        this.advance();
        return arr;
      }
      arr.push(this.parseValue());
      this.skipLineWhitespaceAndComments();
      const next = this.peek();
      if (next === ",") {
        this.advance();
        continue;
      }
      if (next === "]") {
        this.advance();
        return arr;
      }
      this.fail("Expected ',' or ']' in TOML array");
    }

    throw new TomlSyntaxError("Unterminated TOML array", startLine);
  }

  private parseInlineTable(): Record<string, unknown> {
    this.advance(); // '{'
    const obj: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    this.skipHorizontalWhitespace();

    if (this.peek() === "}") {
      this.advance();
      return obj;
    }

    while (!this.isEof()) {
      this.skipHorizontalWhitespace();
      this.parseAssignment(obj);
      this.skipHorizontalWhitespace();
      const next = this.peek();
      if (next === ",") {
        this.advance();
        this.skipHorizontalWhitespace();
        if (this.peek() === "}") {
          this.fail("Trailing comma is not allowed in TOML inline table");
        }
        continue;
      }
      if (next === "}") {
        this.advance();
        return obj;
      }
      this.fail("Expected ',' or '}' in TOML inline table");
    }

    this.fail("Unterminated TOML inline table");
  }

  private parseNumberOrRejectUnsupported(): number {
    const start = this.pos;
    while (!this.isEof() && !this.isValueBoundary(0)) {
      this.advance();
    }
    const raw = this.input.slice(start, this.pos);
    if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
      this.fail("Unsupported date/time value in TOML subset");
    }
    if (/^0[xob]/i.test(raw) || raw.includes("_")) {
      this.fail("Unsupported number format in TOML subset");
    }
    if (!/^[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(raw)) {
      this.fail("Invalid TOML number");
    }
    const num = Number(raw);
    if (!Number.isFinite(num)) {
      this.fail("Number out of finite range");
    }
    return num;
  }
}

/**
 * Parses a strict TOML subset (`[table]`, `[[array.of.tables]]`, strings,
 * booleans, finite decimal numbers, arrays, and single-line inline tables).
 * Rejects unsupported TOML syntax and duplicate keys with line numbers.
 */
export function parseTomlSubset(
  content: string,
  file: string,
): ParseResult<Record<string, unknown>> {
  try {
    const parser = new TomlParser(content);
    return { ok: true, value: parser.parse() };
  } catch (err) {
    if (err instanceof TomlSyntaxError) {
      const error: ParseError = {
        file,
        message: err.message,
        line: err.line,
      };
      return { ok: false, error };
    }
    return { ok: false, error: { file, message: "Invalid TOML syntax" } };
  }
}
