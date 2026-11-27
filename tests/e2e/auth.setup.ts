import { test as setup } from "@playwright/test";
import { ROLE_USERS, storageStatePath } from "./fixtures";
import { signIn } from "./helpers";

for (const u of ROLE_USERS) {
  setup(`sign in as ${u.key}`, async ({ page }) => {
    await signIn(page, u);
    await page.context().storageState({ path: storageStatePath(u.key) });
  });
}
