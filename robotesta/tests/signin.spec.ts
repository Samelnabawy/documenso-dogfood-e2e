import { expect, test } from "@robotesta/playwright-kit";
import { SignInScreen } from "../src/screens/signin.screen.js";

test.use({ storageState: { cookies: [], origins: [] } });

test("a wrong password does not sign in", async ({ page }) => {
  await page.goto("/signin");
  const screen = new SignInScreen(page);
  await screen.email.fill("example@documenso.com");
  await screen.password.fill("not-the-password");
  await screen.signIn.click();
  await expect(page).toHaveURL(/\/signin/);
  await expect(screen.signIn).toBeVisible();
});
