export const EXIT_CODES = Object.freeze({
  CLEAN: 0,
  DRIFT: 1,
  USAGE: 2,
  PARTIAL_FAILURE: 3,
} as const);

export type ExitCode = (typeof EXIT_CODES)[keyof typeof EXIT_CODES];
