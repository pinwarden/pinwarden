export interface ParseError {
  file: string;
  message: string;
  line?: number | undefined;
  column?: number | undefined;
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: ParseError };
