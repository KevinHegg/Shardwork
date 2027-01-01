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
test("One-time runs use the lower limit and preserve standing instructions", async ({page}) => {
  await page.route("https://**/*", r => r.abort());
  await page.addInitScript(() => {
    document.addEventListener("copy", () => { window.copied = document.activeElement.value; });
  });
  await page.goto("http://127.0.0.1:4173/dispatch.html#dot");
  await page.locator("#oneRun").click();
  expect(await page.evaluate(()=>window.copied)).toMatch(/Run once now.*Dot.*Maximum 10 assignments/);
  await page.locator("#dispatchCopy").click();
  expect(await page.evaluate(()=>window.copied)).toMatch(/Maximum 50 assignments/);
  await page.locator("#dispatchLimit").fill("3");
  await page.locator("#oneRun").click();
  expect(await page.evaluate(()=>window.copied)).toMatch(/Maximum 3 assignments/);
  await page.locator("#dispatchAgent").selectOption("Finch");
  await expect(page.locator("#oneRun")).toBeHidden();
});
