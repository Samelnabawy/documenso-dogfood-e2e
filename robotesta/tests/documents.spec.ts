import { expect, test } from "@robotesta/playwright-kit";
import { DocumentsScreen } from "../src/screens/documents.screen.js";

test("a signed-in user sees the documents list", async ({ page }) => {
  await page.goto("/");
  await expect(new DocumentsScreen(page).heading).toBeVisible();
  await expect(page).toHaveURL(/\/documents/);
});
