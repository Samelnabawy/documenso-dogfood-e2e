import type { Locator, Page } from "@playwright/test";

/** Documenso's sign-in page (/signin). */
export class SignInScreen {
  readonly email: Locator;
  readonly password: Locator;
  readonly signIn: Locator;

  constructor(readonly page: Page) {
    this.email = page.getByLabel("Email");
    this.password = page.getByLabel("Password", { exact: true });
    this.signIn = page.getByRole("button", { name: "Sign In" });
  }
}
