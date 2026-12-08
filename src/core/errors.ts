import { EXIT_CODES, type ExitCode } from "./exit-codes.js";

export interface PinwardenErrorOptions {
  exitCode?: ExitCode | undefined;
  cause?: unknown;
}

export class PinwardenError extends Error {
  readonly exitCode: ExitCode;

  constructor(message: string, options?: PinwardenErrorOptions) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "PinwardenError";
    this.exitCode = options?.exitCode ?? EXIT_CODES.USAGE;
  }
}
