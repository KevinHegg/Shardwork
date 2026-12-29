import { test, expect } from "@playwright/test";
for (const width of [390, 1280, 320]) {
  test("practice " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 910 });
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.message));
    await page.goto("http://127.0.0.1:4173");
    await expect(page.locator("#copy")).toBeEnabled();
    expect(await page.evaluate(() => document.body.scrollWidth)).toBe(width);
    await page.screenshot({ path: "/tmp/sw" + width + ".png", fullPage: true });
    await page.click("#preview");
    expect(
      (await page.locator("dialog textarea").inputValue()).length,
    ).toBeGreaterThan(5400);
    await page.click("#close");
    await page.click("#sample");
    await page.click("#send");
    await expect(page.locator("#result")).toContainText("period match");
    await page.click('a[href="#log"]');
    await expect(page.locator("#history")).toContainText("Practice example");
    await page.reload();
    await expect(page.locator("#history")).toContainText("Practice example");
    await page.click('a[href="#registry"]');
    await expect(page.locator("#registry")).toContainText("No entries");
    expect(errors).toEqual([]);
  });
}
