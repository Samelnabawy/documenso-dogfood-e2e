import type { Page } from "@playwright/test";
import { AccountPool } from "./accountPool.js";
import { type RunPolicy } from "./envFile.js";
import { type SecretProvider, type SecretValue, type VaultClient } from "./secrets.js";
import { type TestData } from "./testData.js";
/**
 * What the config helper hands every worker, in the project's metadata (test.use cannot change
 * it). Robotesta's public key is NOT here. In CI and the sandbox the file is verified with the key
 * compiled into the kit (src/robotestaPublicKey.ts) and nothing else. On a person's own machine
 * ROBOTESTA_ENV_PUBLIC_KEY is accepted, with a warning; there the repository's own
 * playwright.config.ts can set that variable and point at a file it signed itself (a local run
 * is the person's own; see the README, "Trust root").
 */
export interface KitRuntimeOptions {
    envFile: string;
    environment: string;
    rootDir: string;
    roles: string[];
    dotenvPath: string;
}
/** What a setup test's sign-in step receives for one worker's account. */
export interface SignInStep {
    page: Page;
    username: string | SecretValue;
    password: SecretValue;
}
export type SignInFixture = (role: string, perform: (step: SignInStep) => Promise<void>) => Promise<void>;
interface KitWorkerFixtures {
    vaultClient: VaultClient | undefined;
    robotesta: RunPolicy;
    secrets: SecretProvider;
    accounts: AccountPool;
    /** U-T2-S1-26 slice 2: the environment's data set and the worker's rt- records (swept when the worker ends). */
    data: TestData;
}
interface KitTestFixtures {
    robotestaGate: void;
    signIn: SignInFixture;
}
/**
 * The kit's `test`: Playwright's own, with the signed environment's policy loaded and verified in
 * every worker and handed to the kit's runtime (src/runtime.ts), which guards every browser and
 * request context the worker creates. The gate selects production-safe tests and checks the base
 * URL; sign-in is available only in the setup project, with recording off.
 */
export declare const test: import("@playwright/test").TestType<import("@playwright/test").PlaywrightTestArgs & import("@playwright/test").PlaywrightTestOptions & KitTestFixtures, import("@playwright/test").PlaywrightWorkerArgs & import("@playwright/test").PlaywrightWorkerOptions & KitWorkerFixtures>;
export { expect } from "@playwright/test";
