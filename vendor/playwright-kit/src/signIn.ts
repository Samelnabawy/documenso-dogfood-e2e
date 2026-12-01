import type { Page, TestInfo } from "@playwright/test";
import { KitError } from "./errors.js";
import type { SecretValue } from "./secrets.js";

/**
 * Sign-in helpers. Sign-in happens only in the setup project, with trace and video off (VISION
 * §10, security of runs item 3); the other projects reuse the saved session from `.auth/`.
 */

/** The project metadata key the config helper sets; the fixtures read it. */
export const PROJECT_ROLE_KEY = "robotestaRole";
/** The project metadata key that carries the kit's runtime options to every worker. */
export const RUNTIME_KEY = "robotesta";
export type ProjectRole = "setup" | "ui" | "api";

function recordingMode(v: unknown): string {
  if (v === undefined || v === null) return "off";
  if (typeof v === "string") return v;
  if (typeof v === "object" && typeof (v as { mode?: unknown }).mode === "string") return (v as { mode: string }).mode;
  return "unknown";
}

/** Refuses outside the setup project, and inside it while trace or video is on. */
export function assertSetupProject(testInfo: Pick<TestInfo, "project">): void {
  const role = (testInfo.project.metadata as Record<string, unknown> | undefined)?.[PROJECT_ROLE_KEY];
  if (role !== "setup") throw new KitError("SIGN_IN_OUTSIDE_SETUP", `project ${testInfo.project.name}`);
  const use = testInfo.project.use as { trace?: unknown; video?: unknown };
  if (recordingMode(use.trace) !== "off" || recordingMode(use.video) !== "off") throw new KitError("SETUP_RECORDING_ON");
}

/**
 * Refuses unless trace, video and screenshots are off in the EFFECTIVE settings of the running
 * test (the fixture values, which include a test.use in the setup file), not only the project's.
 */
export function assertNoRecording(effective: { trace?: unknown; video?: unknown; screenshot?: unknown }): void {
  for (const v of [effective.trace, effective.video, effective.screenshot]) {
    if (recordingMode(v) !== "off") throw new KitError("SETUP_RECORDING_ON");
  }
}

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

const reveal = (v: string | SecretValue): string => (typeof v === "string" ? v : v.reveal());

/** Fills a sign-in form and waits for the app's signed-in signal. */
export async function signInWithForm(page: Page, form: FormSignIn): Promise<void> {
  await page.goto(form.url);
  const user = form.usernameTestId ? page.getByTestId(form.usernameTestId) : page.getByLabel(form.usernameLabel ?? "Email");
  const pass = form.passwordTestId ? page.getByTestId(form.passwordTestId) : page.getByLabel(form.passwordLabel ?? "Password");
  const submit = form.submitTestId ? page.getByTestId(form.submitTestId) : page.getByRole("button", { name: form.submitName ?? "Sign in" });
  await user.fill(reveal(form.username));
  await pass.fill(form.password.reveal());
  await submit.click();
  await form.signedIn(page);
}
