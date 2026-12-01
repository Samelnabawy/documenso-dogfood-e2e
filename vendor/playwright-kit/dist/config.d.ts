import type { PlaywrightTestConfig } from "@playwright/test";
export interface RobotestaConfigOptions {
    /** The test repository's root (the folder of playwright.config.ts). */
    rootDir: string;
    /** Roles the setup project signs in; the first is the one ui and api tests run as. */
    roles: string[];
    /** Default `<rootDir>/robotesta.env.yml`. */
    envFile?: string;
    /** Default ROBOTESTA_ENV. */
    environment?: string;
    /** Default `<rootDir>/tests`. */
    testDir?: string;
    /** Default `<rootDir>/.env` (only used when the signed file names the dotenv provider). */
    dotenvPath?: string;
    /** Upper bound on workers; the session cap and the account count lower it further. */
    workers?: number;
    /** The process environment (injectable for tests). Robotesta's key is read from its ROBOTESTA_ENV_PUBLIC_KEY only. */
    env?: NodeJS.ProcessEnv;
}
/**
 * The scaffold's playwright.config.ts in one call: projects `setup`, `ui` and `api`; sign-in only
 * in `setup`, with trace, video and screenshots off there; signed-in sessions under `.auth/`
 * (checked ignored and untracked before anything runs); the base URL from the signed file
 * (BASE_URL may only pick one of the environment's own hosts); service workers blocked; and on a
 * production-safe environment only `@prod-safe` tests without an `@risk:` tag, no recordings.
 */
export declare function defineRobotestaConfig(options: RobotestaConfigOptions): PlaywrightTestConfig;
