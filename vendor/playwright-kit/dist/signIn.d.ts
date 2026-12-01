import type { Page, TestInfo } from "@playwright/test";
import type { SecretValue } from "./secrets.js";
/**
 * Sign-in helpers. Sign-in happens only in the setup project, with trace and video off (VISION
 * §10, security of runs item 3); the other projects reuse the saved session from `.auth/`.
 */
/** The project metadata key the config helper sets; the fixtures read it. */
export declare const PROJECT_ROLE_KEY = "robotestaRole";
/** The project metadata key that carries the kit's runtime options to every worker. */
export declare const RUNTIME_KEY = "robotesta";
export type ProjectRole = "setup" | "ui" | "api";
/** Refuses outside the setup project, and inside it while trace or video is on. */
export declare function assertSetupProject(testInfo: Pick<TestInfo, "project">): void;
/**
 * Refuses unless trace, video and screenshots are off in the EFFECTIVE settings of the running
 * test (the fixture values, which include a test.use in the setup file), not only the project's.
 */
export declare function assertNoRecording(effective: {
    trace?: unknown;
    video?: unknown;
    screenshot?: unknown;
}): void;
export interface FormSignIn {
    /** The sign-in page (absolute, or relative to the base URL). */
    url: string;
    username: string | SecretValue;
    password: SecretValue;
    /** Locator order (VISION §11): a test ID when the app has one, else the label or role. */
    usernameTestId?: string;
    passwordTestId?: string;
    submitTestId?: string;
    usernameLabel?: string;
    passwordLabel?: string;
    submitName?: string;
    /** Resolves when the app shows it is signed in (e.g. an account menu is visible). */
    signedIn: (page: Page) => Promise<void>;
}
/** Fills a sign-in form and waits for the app's signed-in signal. */
export declare function signInWithForm(page: Page, form: FormSignIn): Promise<void>;
