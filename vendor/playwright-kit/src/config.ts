import path from "node:path";
import type { PlaywrightTestConfig, Project } from "@playwright/test";
import { assertAuthDirProtected, AUTH_DIR } from "./authDir.js";
import { loadRunPolicy, resolveBaseUrl, sandboxProxy } from "./envFile.js";
import { KitError } from "./errors.js";
import type { KitRuntimeOptions } from "./fixtures.js";
import { PROJECT_ROLE_KEY, RUNTIME_KEY, type ProjectRole } from "./signIn.js";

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

const SETUP_FILES = /.*\.setup\.ts$/;
const LAYER_API = /@layer:api/;
const RISK = /@risk:/;
const PROD_SAFE = /@prod-safe/;
const ROLE = /^[a-z][a-z0-9-]{0,39}$/;

/**
 * The scaffold's playwright.config.ts in one call: projects `setup`, `ui` and `api`; sign-in only
 * in `setup`, with trace, video and screenshots off there; signed-in sessions under `.auth/`
 * (checked ignored and untracked before anything runs); the base URL from the signed file
 * (BASE_URL may only pick one of the environment's own hosts); service workers blocked; and on a
 * production-safe environment only `@prod-safe` tests without an `@risk:` tag, no recordings.
 */
export function defineRobotestaConfig(options: RobotestaConfigOptions): PlaywrightTestConfig {
  const env = options.env ?? process.env;
  if (options.roles.length === 0 || !options.roles.every((r) => ROLE.test(r))) throw new KitError("ROLE_INVALID");
  const envFile = options.envFile ?? path.join(options.rootDir, "robotesta.env.yml");
  const policy = loadRunPolicy({ path: envFile, environment: options.environment, env });
  const baseURL = resolveBaseUrl(policy, env.BASE_URL);
  assertAuthDirProtected(options.rootDir, options.roles);

  const caps = [options.workers ?? 4, policy.sessionsMax ?? Number.POSITIVE_INFINITY];
  for (const role of options.roles) {
    const provided = policy.accounts[role];
    if (provided) caps.push(provided.length);
  }
  const workers = Math.max(1, Math.min(...caps));

  // Carried in each project's metadata: test.use cannot change it. No key here (run environment only).
  const runtime: KitRuntimeOptions = {
    envFile,
    environment: policy.environment,
    rootDir: options.rootDir,
    roles: options.roles,
    dotenvPath: options.dotenvPath ?? path.join(options.rootDir, ".env"),
  };
  const recordingsOff = { trace: "off", video: "off", screenshot: "off" } as const;
  // In Robotesta's sandbox the container's only way out is the run's egress proxy (lane N7).
  const proxy = sandboxProxy();
  const shared = { baseURL, serviceWorkers: "block" as const, ...(proxy ? { proxy } : {}) };
  const metadata = (role: ProjectRole) => ({ [PROJECT_ROLE_KEY]: role, [RUNTIME_KEY]: runtime });

  // Production-safe: the selection lives here and again in the fixtures (robotestaGate).
  const uiGrep = policy.productionSafe ? PROD_SAFE : undefined;
  const apiGrep = policy.productionSafe ? /^(?=[\s\S]*@layer:api)(?=[\s\S]*@prod-safe)/ : LAYER_API;
  const uiInvert = policy.productionSafe ? [LAYER_API, RISK] : [LAYER_API];
  const apiInvert = policy.productionSafe ? [RISK] : undefined;
  const testUse = policy.productionSafe ? { ...shared, ...recordingsOff } : shared;

  const projects: Project[] = [
    {
      name: "setup",
      testMatch: SETUP_FILES,
      metadata: metadata("setup"),
      use: { ...shared, ...recordingsOff },
      // Whatever the setup project writes stays under .auth/: ignored by git, refused by assertUploadable.
      outputDir: path.join(options.rootDir, AUTH_DIR, "setup-results"),
    },
    {
      name: "ui",
      dependencies: ["setup"],
      testIgnore: SETUP_FILES,
      grep: uiGrep,
      grepInvert: uiInvert,
      metadata: metadata("ui"),
      use: testUse,
    },
    {
      name: "api",
      dependencies: ["setup"],
      testIgnore: SETUP_FILES,
      grep: apiGrep,
      grepInvert: apiInvert,
      metadata: metadata("api"),
      use: testUse,
    },
  ];

  return {
    testDir: options.testDir ?? path.join(options.rootDir, "tests"),
    workers,
    forbidOnly: true,
    use: shared,
    projects,
  };
}
