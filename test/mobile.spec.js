import { test, expect } from "@playwright/test";
test("Visitors can reach Copy and use both pickers in single rows", async ({
  page,
}) => {
  await page.route("https://**/*", (r) => r.abort());
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 664 });
    await page.goto("http://127.0.0.1:4173/");
    await expect(page.locator("#copyVisit")).toBeInViewport({ ratio: 1 });
    await page.locator("#taskOptions summary").click();
    for (const [id, n] of [
      ["visitKind", 2],
      ["sizePicker", 5],
    ]) {
      const buttons = page.locator("#" + id + " button");
      await expect(buttons).toHaveCount(n);
      const boxes = await buttons.evaluateAll((list) =>
        list.map((b) => b.getBoundingClientRect().toJSON()),
      );
      expect(new Set(boxes.map((b) => b.top)).size).toBe(1);
      expect(boxes.every((b) => b.height >= 44 && b.right <= width)).toBe(true);
    }
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(width);
  }
});
