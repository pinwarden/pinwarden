import os from "node:os";

const WINDOWS_DRIVE_ROOT_RE = /^[A-Za-z]:\/$/;
const WINDOWS_DRIVE_PREFIX_RE = /^[A-Za-z]:/;

/**
 * Normalizes separators to forward slashes, collapses duplicate slashes
 * (preserving a leading UNC `//` prefix), and trims trailing slashes except roots.
 */
export function normalizePath(inputPath: string): string {
  const trimmed = inputPath.trim();
  if (trimmed === "") {
    return "";
  }

  const withForward = trimmed.replace(/\\/g, "/");
  const isUnc = withForward.startsWith("//");
  const collapsed = isUnc
    ? `//${withForward.slice(2).replace(/\/+/g, "/")}`
    : withForward.replace(/\/+/g, "/");

  if (collapsed === "/" || collapsed === "~" || WINDOWS_DRIVE_ROOT_RE.test(collapsed)) {
    return collapsed;
  }

  if (isUnc) {
    return collapsed.replace(/\/+$/, "") || "//";
  }

  return collapsed.replace(/\/+$/, "");
}

export interface TildePathOptions {
  homeDir?: string | undefined;
  platform?: NodeJS.Platform | undefined;
}

/**
 * Replaces a leading home directory with `~` and normalizes separators.
 * Existing `~` paths are preserved and normalized.
 */
export function tildePath(inputPath: string, options?: TildePathOptions): string {
  const normalized = normalizePath(inputPath);
  if (normalized === "" || normalized === "~" || normalized.startsWith("~/")) {
    return normalized;
  }

  const rawHome = options?.homeDir ?? os.homedir();
  const home = normalizePath(rawHome);
  if (home === "" || home === "/") {
    return normalized;
  }

  const caseInsensitive = (options?.platform ?? process.platform) === "win32";
  const normCmp = caseInsensitive ? normalized.toLowerCase() : normalized;
  const homeCmp = caseInsensitive ? home.toLowerCase() : home;

  if (normCmp === homeCmp) {
    return "~";
  }

  const prefix = `${homeCmp}/`;
  if (normCmp.startsWith(prefix)) {
    return `~/${normalized.slice(home.length + 1)}`;
  }

  return normalized;
}

export interface ResolveConfigDirOptions {
  platform?: NodeJS.Platform | undefined;
  env?: Record<string, string | undefined> | undefined;
  homeDir?: string | undefined;
}

/**
 * Resolves the OS-appropriate Pinwarden configuration directory (normalized).
 */
export function resolveConfigDir(options?: ResolveConfigDirOptions): string {
  const platform = options?.platform ?? process.platform;
  const env = options?.env ?? process.env;
  const home = normalizePath(options?.homeDir ?? os.homedir());

  if (platform === "win32") {
    const appData = env.APPDATA?.trim();
    if (appData) {
      return `${normalizePath(appData)}/pinwarden`;
    }
    return `${home}/AppData/Roaming/pinwarden`;
  }

  const xdg = env.XDG_CONFIG_HOME?.trim();
  if (xdg) {
    return `${normalizePath(xdg)}/pinwarden`;
  }

  if (platform === "darwin") {
    return `${home}/Library/Application Support/pinwarden`;
  }

  return `${home}/.config/pinwarden`;
}

/**
 * Returns true only for safe relative file paths without traversal (`..`),
 * absolute prefixes, drive letters, UNC paths, or null bytes.
 */
export function isSafeRelativePath(inputPath: string): boolean {
  if (inputPath.includes("\0")) {
    return false;
  }

  const trimmed = inputPath.trim();
  if (trimmed === "" || trimmed === ".") {
    return false;
  }

  const withForward = trimmed.replace(/\\/g, "/");

  if (
    withForward.startsWith("/") ||
    withForward.startsWith("~") ||
    WINDOWS_DRIVE_PREFIX_RE.test(withForward)
  ) {
    return false;
  }

  const segments = withForward.split("/");
  for (const seg of segments) {
    if (seg === "..") {
      return false;
    }
  }

  return true;
}
