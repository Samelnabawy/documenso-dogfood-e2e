import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import type { BrowserContext } from "@playwright/test";
import { KitError } from "./errors.js";

/**
 * `.auth/` holds the signed-in sessions the setup project writes (VISION §10, security of runs
 * item 3): never committed, never uploaded. `assertAuthDirProtected` checks the repository
 * ignores it and tracks nothing in it; `assertUploadable` is the check the reporter (U-T2-S1-19)
 * calls on every file before it uploads anything.
 */
export const AUTH_DIR = ".auth";

const ROLE = /^[a-z][a-z0-9-]{0,39}$/;

/** `<root>/.auth/<role>-w<worker>.json`: one signed-in session per role and worker. */
export function authStatePath(rootDir: string, role: string, worker: number): string {
  if (!ROLE.test(role)) throw new KitError("ROLE_INVALID");
  if (!Number.isInteger(worker) || worker < 0) throw new KitError("ROLE_INVALID", "worker index");
  return path.join(rootDir, AUTH_DIR, `${role}-w${worker}.json`);
}

function git(rootDir: string, args: string[]): { status: number; stdout: string } {
  try {
    const stdout = execFileSync("git", args, { cwd: rootDir, stdio: ["ignore", "pipe", "ignore"], encoding: "utf8" });
    return { status: 0, stdout };
  } catch (e) {
    const status = typeof (e as { status?: unknown }).status === "number" ? (e as { status: number }).status : -1;
    return { status, stdout: "" };
  }
}

/**
 * Refuses unless git ignores the `.auth` directory itself and tracks nothing in it but a
 * `.gitignore`. Git cannot un-ignore a file inside an ignored directory, so an ignored directory
 * covers every file the kit writes there (`<role>-w<n>.json`, `setup-results/`); a pattern such
 * as `.auth/*` with `!.auth/customer-w0.json` leaves the directory itself not ignored and is refused.
 * The directory is created first (git only knows a path is a directory when it exists).
 */
export function assertAuthDirProtected(rootDir: string, roles: readonly string[] = []): void {
  mkdirSync(path.join(rootDir, AUTH_DIR), { recursive: true, mode: 0o700 });
  const probes = [AUTH_DIR, ...roles.map((r) => path.relative(rootDir, authStatePath(rootDir, r, 0))), path.join(AUTH_DIR, "setup-results", "trace.zip")];
  for (const p of probes) {
    const probe = git(rootDir, ["check-ignore", "-q", "--no-index", "--", p]);
    if (probe.status === 1) throw new KitError("AUTH_DIR_NOT_IGNORED", "add .auth/ to .gitignore");
    if (probe.status !== 0) throw new KitError("AUTH_DIR_CHECK_FAILED", "git check-ignore did not run");
  }
  const tracked = git(rootDir, ["ls-files", "--", AUTH_DIR]);
  if (tracked.status !== 0) throw new KitError("AUTH_DIR_CHECK_FAILED", "git ls-files did not run");
  const files = tracked.stdout.split("\n").filter((l) => l.trim() !== "");
  if (files.some((f) => path.basename(f) !== ".gitignore")) throw new KitError("AUTH_DIR_COMMITTED", "remove .auth/ from the repository");
}

/**
 * The reporter's upload check: refuses a file under any `.auth` directory (any case, symlinks
 * resolved) and any artifact of the setup project, which signs in.
 */
export function assertUploadable(filePath: string, origin: { project?: string } = {}): void {
  if (origin.project !== undefined && origin.project.toLowerCase() === "setup") throw new KitError("AUTH_FILE_UPLOAD_REFUSED", "setup project");
  const candidates = [filePath];
  try {
    candidates.push(realpathSync(filePath));
  } catch {
    // A file that does not exist (yet) is judged by its name.
  }
  for (const c of candidates) {
    const parts = path.normalize(c).split(/[\\/]+/).map((p) => p.toLowerCase());
    if (parts.includes(AUTH_DIR)) throw new KitError("AUTH_FILE_UPLOAD_REFUSED");
  }
}

/** Saves a context's signed-in state under `.auth/` (directory 0700, file 0600). */
export async function saveAuthState(context: BrowserContext, rootDir: string, role: string, worker: number): Promise<string> {
  const file = authStatePath(rootDir, role, worker);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  await context.storageState({ path: file });
  chmodSync(file, 0o600);
  return file;
}
