import type { ParseError, ParseResult } from "./types.js";

class Json5SyntaxError extends Error {
  readonly line: number;
  readonly column: number;

  constructor(message: string, line: number, column: number) {
    super(message);
    this.line = line;
    this.column = column;
  }
}

class Json5Parser {
  private pos = 0;
  private line = 1;
  private column = 1;

  constructor(private readonly input: string) {}

  parse(): unknown {
    this.skipWhitespaceAndComments();
    if (this.isEof()) {
      this.fail("Empty JSON5 document");
    }
    const value = this.parseValue();
    this.skipWhitespaceAndComments();
    if (!this.isEof()) {
      this.fail("Unexpected trailing content in JSON5");
    }
    return value;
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
      this.column = 1;
    } else {
      this.column++;
    }
    return ch;
  }

  private fail(message: string): never {
    throw new Json5SyntaxError(message, this.line, this.column);
  }

  private skipWhitespaceAndComments(): void {
    while (!this.isEof()) {
      const ch = this.peek();
      if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
        this.advance();
        continue;
      }
      if (ch === "/" && this.peek(1) === "/") {
        this.advance();
        this.advance();
        while (!this.isEof() && this.peek() !== "\n") {
          this.advance();
        }
        continue;
      }
      if (ch === "/" && this.peek(1) === "*") {
        const startLine = this.line;
        const startCol = this.column;
        this.advance();
        this.advance();
        let closed = false;
        while (!this.isEof()) {
          if (this.peek() === "*" && this.peek(1) === "/") {
            this.advance();
            this.advance();
            closed = true;
            break;
          }
          this.advance();
        }
        if (!closed) {
          throw new Json5SyntaxError("Unterminated block comment", startLine, startCol);
        }
        continue;
      }
      break;
    }
  }

  private parseValue(): unknown {
    this.skipWhitespaceAndComments();
    const ch = this.peek();

    if (ch === "{") {
      return this.parseObject();
    }
    if (ch === "[") {
      return this.parseArray();
    }
    if (ch === '"' || ch === "'") {
      return this.parseString(ch);
    }
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      return this.parseNumber();
    }
    if (ch === "+" || ch === ".") {
      this.fail("Unsupported JSON5 number syntax");
    }
    if (this.input.startsWith("true", this.pos) && !this.isIdentPart(this.peek(4))) {
      for (let i = 0; i < 4; i++) this.advance();
      return true;
    }
    if (this.input.startsWith("false", this.pos) && !this.isIdentPart(this.peek(5))) {
      for (let i = 0; i < 5; i++) this.advance();
      return false;
    }
    if (this.input.startsWith("null", this.pos) && !this.isIdentPart(this.peek(4))) {
      for (let i = 0; i < 4; i++) this.advance();
      return null;
    }
    if (
      (this.input.startsWith("Infinity", this.pos) && !this.isIdentPart(this.peek(8))) ||
      (this.input.startsWith("NaN", this.pos) && !this.isIdentPart(this.peek(3)))
    ) {
      this.fail("Unsupported JSON5 literal (Infinity/NaN)");
    }

    this.fail("Unexpected token in JSON5");
  }

  private parseObject(): Record<string, unknown> {
    this.advance(); // '{'
    const obj: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    this.skipWhitespaceAndComments();

    if (this.peek() === "}") {
      this.advance();
      return obj;
    }

    while (!this.isEof()) {
      this.skipWhitespaceAndComments();
      const key = this.parseKey();
      this.skipWhitespaceAndComments();
      if (this.peek() !== ":") {
        this.fail("Expected ':' after object key");
      }
      this.advance();
      const val = this.parseValue();
      if (Object.hasOwn(obj, key)) {
        this.fail(`Duplicate key "${key}"`);
      }
      obj[key] = val;

      this.skipWhitespaceAndComments();
      const next = this.peek();
      if (next === ",") {
        this.advance();
        this.skipWhitespaceAndComments();
        if (this.peek() === "}") {
          this.advance();
          return obj;
        }
        continue;
      }
      if (next === "}") {
        this.advance();
        return obj;
      }
      this.fail("Expected ',' or '}' in object");
    }

    this.fail("Unterminated object");
  }

  private parseArray(): unknown[] {
    this.advance(); // '['
    const arr: unknown[] = [];
    this.skipWhitespaceAndComments();

    if (this.peek() === "]") {
      this.advance();
      return arr;
    }

    while (!this.isEof()) {
      const val = this.parseValue();
      arr.push(val);
      this.skipWhitespaceAndComments();
      const next = this.peek();
      if (next === ",") {
        this.advance();
        this.skipWhitespaceAndComments();
        if (this.peek() === "]") {
          this.advance();
          return arr;
        }
        continue;
      }
      if (next === "]") {
        this.advance();
        return arr;
      }
      this.fail("Expected ',' or ']' in array");
    }

    this.fail("Unterminated array");
  }

  private parseKey(): string {
    const ch = this.peek();
    if (ch === '"' || ch === "'") {
      return this.parseString(ch);
    }
    if (this.isIdentStart(ch)) {
      let key = "";
      while (!this.isEof() && this.isIdentPart(this.peek())) {
        key += this.advance();
      }
      return key;
    }
    this.fail("Expected object key");
  }

  private isIdentStart(ch: string): boolean {
    return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_" || ch === "$";
  }

  private isIdentPart(ch: string): boolean {
    return this.isIdentStart(ch) || (ch >= "0" && ch <= "9") || ch === "-";
  }

  private parseString(quote: string): string {
    const startLine = this.line;
    const startCol = this.column;
    this.advance(); // opening quote
    let out = "";

    while (!this.isEof()) {
      const ch = this.advance();
      if (ch === quote) {
        return out;
      }
      if (ch === "\n" || ch === "\r") {
        throw new Json5SyntaxError("Unescaped newline in string", startLine, startCol);
      }
      if (ch === "\\") {
        if (this.isEof()) {
          throw new Json5SyntaxError("Unterminated escape sequence", startLine, startCol);
        }
        const esc = this.advance();
        switch (esc) {
          case '"':
          case "'":
          case "\\":
          case "/":
            out += esc;
            break;
          case "b":
            out += "\b";
            break;
          case "f":
            out += "\f";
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
          case "u": {
            const hex = this.input.slice(this.pos, this.pos + 4);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
              this.fail("Invalid unicode escape");
            }
            for (let i = 0; i < 4; i++) this.advance();
            out += String.fromCharCode(Number.parseInt(hex, 16));
            break;
          }
          case "\n":
          case "\r":
            this.fail("Unsupported multiline string continuation in JSON5 subset");
            break;
          default:
            this.fail("Unsupported escape sequence in JSON5 subset");
        }
        continue;
      }
      out += ch;
    }

    throw new Json5SyntaxError("Unterminated string", startLine, startCol);
  }

  private parseNumber(): number {
    const start = this.pos;
    if (this.peek() === "-") {
      this.advance();
    }
    if (this.peek() === "0" && (this.peek(1) === "x" || this.peek(1) === "X")) {
      this.fail("Unsupported hexadecimal number in JSON5 subset");
    }
    if (this.peek() === "0") {
      this.advance();
      if (this.peek() >= "0" && this.peek() <= "9") {
        this.fail("Invalid leading zero in number");
      }
    } else if (this.peek() >= "1" && this.peek() <= "9") {
      while (this.peek() >= "0" && this.peek() <= "9") {
        this.advance();
      }
    } else {
      this.fail("Invalid number syntax");
    }

    if (this.peek() === ".") {
      this.advance();
      if (!(this.peek() >= "0" && this.peek() <= "9")) {
        this.fail("Invalid decimal number syntax");
      }
      while (this.peek() >= "0" && this.peek() <= "9") {
        this.advance();
      }
    }

    if (this.peek() === "e" || this.peek() === "E") {
      this.advance();
      if (this.peek() === "+" || this.peek() === "-") {
        this.advance();
      }
      if (!(this.peek() >= "0" && this.peek() <= "9")) {
        this.fail("Invalid exponent in number");
      }
      while (this.peek() >= "0" && this.peek() <= "9") {
        this.advance();
      }
    }

    const num = Number(this.input.slice(start, this.pos));
    if (!Number.isFinite(num)) {
      this.fail("Number out of finite range");
    }
    return num;
  }
}

/**
 * Parses a strict JSON5 subset (comments, trailing commas, unquoted keys,
 * single-quoted strings). Rejects unsupported JSON5 features with line/column.
 */
export function parseJson5Subset<T = unknown>(content: string, file: string): ParseResult<T> {
  try {
    const parser = new Json5Parser(content);
    const value = parser.parse() as T;
    return { ok: true, value };
  } catch (err) {
    if (err instanceof Json5SyntaxError) {
      const error: ParseError = {
        file,
        message: err.message,
        line: err.line,
        column: err.column,
      };
      return { ok: false, error };
    }
    return { ok: false, error: { file, message: "Invalid JSON5 syntax" } };
  }
}
