import { test, expect } from "@playwright/test";
test("Visitors can reach Copy and use the ten-shard picker without opening Options", async ({
  page,
}) => {
  await page.route("https://**/*", (r) => r.abort());
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 664 });
    await page.goto("http://127.0.0.1:4173/");
    await expect(page.locator("#copyVisit")).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("button", {name:"10",exact:true})).toBeVisible();
    await page.locator("#taskOptions summary").click();
    for (const [id, n] of [
      ["visitKind", 2],
      ["sizePicker", 10],
    ]) {
      const buttons = page.locator("#" + id + " button");
      await expect(buttons).toHaveCount(n);
      const boxes = await buttons.evaluateAll((list) =>
        list.map((b) => b.getBoundingClientRect().toJSON()),
      );
      expect(new Set(boxes.map((b) => b.top)).size).toBe(id === "sizePicker" ? 2 : 1);
      expect(boxes.every((b) => b.height >= 44 && b.right <= width)).toBe(true);
    }
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(width);
  }
});

test("News and the owner dashboard are reachable by phone", async ({ page }) => {
  await page.route("https://**/*", (r) => r.abort());
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 664 });
    await page.goto("http://127.0.0.1:4173/");
    const nav = page.getByRole("navigation", { name: "Main" });
    await nav.getByRole("link", { name: "News", exact: true }).click();
    await expect(page.locator("#news")).toBeVisible();
    const tools = page.getByRole("group", { name: "Owner tools" });
    await tools.scrollIntoViewIfNeeded();
    await expect(tools).toBeInViewport({ ratio: 1 });
    if (width === 390) await page.screenshot({ path: "/tmp/sw-footer.png" });
    await tools.getByRole("link", { name: "Dashboard" }).click();
    await expect(page).toHaveURL(/agents\.html\?owner=1/);
    await expect(page.locator("#faceID")).toBeVisible();
  }
});
