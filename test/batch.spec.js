import { test, expect } from "@playwright/test";
test("Batch control bounds the standing prompt", async ({ page }) => {
  await page.route("**/rest/v1/sw_mission_public**", (r) =>
    r.fulfill({ json: [] }),
  );
  await page.goto("http://127.0.0.1:4173/mission.html#dot");
  await expect(page.locator("#dispatchText")).toHaveValue(
    /Maximum 50 assignments/,
  );
  await page.locator("#dispatchLimit").fill("51");
  await expect(page.locator("#dispatchCopy")).toBeDisabled();
  await page.locator("#dispatchLimit").fill("2");
  await expect(page.locator("#dispatchText")).toHaveValue(
    /Maximum 2 assignments/,
  );
});
