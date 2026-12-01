// The only place that signs in (the kit's setup project).
import { test } from "@robotesta/playwright-kit";
import { DocumentsScreen } from "../src/screens/documents.screen.js";
import { SignInScreen } from "../src/screens/signin.screen.js";

test("sign in the example user", async ({ signIn }) => {
  await signIn("user", async ({ page, username, password }) => {
    await page.goto("/signin");
    const screen = new SignInScreen(page);
    await screen.email.fill(typeof username === "string" ? username : username.reveal());
    await screen.password.fill(password.reveal());
    await screen.signIn.click();
    await new DocumentsScreen(page).heading.waitFor();
  });
});
