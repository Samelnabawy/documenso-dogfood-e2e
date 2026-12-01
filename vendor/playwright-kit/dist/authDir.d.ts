import type { BrowserContext } from "@playwright/test";
/**
 * `.auth/` holds the signed-in sessions the setup project writes (VISION §10, security of runs
 * item 3): never committed, never uploaded. `assertAuthDirProtected` checks the repository
 * ignores it and tracks nothing in it; `assertUploadable` is the check the reporter (U-T2-S1-19)
 * calls on every file before it uploads anything.
 */
export declare const AUTH_DIR = ".auth";
/** `<root>/.auth/<role>-w<worker>.json`: one signed-in session per role and worker. */
export declare function authStatePath(rootDir: string, role: string, worker: number): string;
/**
 * Refuses unless git ignores the `.auth` directory itself and tracks nothing in it but a
 * `.gitignore`. Git cannot un-ignore a file inside an ignored directory, so an ignored directory
 * covers every file the kit writes there (`<role>-w<n>.json`, `setup-results/`); a pattern such
 * as `.auth/*` with `!.auth/customer-w0.json` leaves the directory itself not ignored and is refused.
 * The directory is created first (git only knows a path is a directory when it exists).
 */
export declare function assertAuthDirProtected(rootDir: string, roles?: readonly string[]): void;
/**
 * The reporter's upload check: refuses a file under any `.auth` directory (any case, symlinks
 * resolved) and any artifact of the setup project, which signs in.
 */
export declare function assertUploadable(filePath: string, origin?: {
    project?: string;
}): void;
/** Saves a context's signed-in state under `.auth/` (directory 0700, file 0600). */
export declare function saveAuthState(context: BrowserContext, rootDir: string, role: string, worker: number): Promise<string>;
