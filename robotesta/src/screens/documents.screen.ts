import type { Locator, Page } from "@playwright/test";

/** The documents list a signed-in person lands on. */
export class DocumentsScreen {
  readonly heading: Locator;

  constructor(readonly page: Page) {
    this.heading = page.getByRole("heading", { name: "Documents" });
  }
}
