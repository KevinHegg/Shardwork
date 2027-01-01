import { digest } from "../docs/core.js";
import { test, expect } from "@playwright/test";
for (const width of [390, 1200])
  test(
    "Visitor warm-up, prompt match, return after refresh without restoring prompt " +
      width,
    async ({ page, context }) => {
      await page.setViewportSize({ width, height: 860 });
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      let ticket,
        submitted = 0;
      await page.route("**/rest/v1/rpc/sw_{community,pack}", async (route) => {
        const body = route.request().postDataJSON();
        if (body.op === "start")
          ticket = {
            status: "open",
            id: "0123abcd-0000-0000-0000-000000000001",
            hash: "9".repeat(64),
            expires: new Date(Date.now() + 86400000).toISOString(),
            span: 32,
            samples: 640,
            data:
              Array.from(
                { length: 640 },
                (_, i) => i / 20 + "," + Math.round(Math.cos(i) * 220),
              ).join("\n") + "\n",
          };
        if (body.op === "start") ticket.hash = await digest(ticket.data);
        if (body.op === "submit") {
          submitted++;
          ticket = {
            id: ticket.id,
            status: "saved",
            verdict: "uncertain",
            receipt: "test-receipt",
          };
        }
        return route.fulfill({
          json: body.op === "start" ? { results: [ticket] } : ticket,
        });
      });
      await page.route("**/intake", (route) =>
        route.fulfill({ json: { entries: [], history: [], shard: null } }),
      );
      await page.goto("http://127.0.0.1:4173/participate.html");
      await page.click("#warm summary");
      await page.click("#single");
      await expect(page.locator("#hint")).toContainText("One dip");
      expect(ticket).toBeUndefined();
      await page.screenshot({ path: "/tmp/warm" + width + ".png" });
      await page.click("#repeat");
      await page.click("#copyVisit");
      await expect(page.locator("#copyStatus")).toContainText("Copied");
      const text = await page.evaluate(() => navigator.clipboard.readText());
      expect(text).toContain(ticket.data.trim());
      expect(text).not.toContain(
        await page.evaluate(() => sessionStorage.getItem("sw-visitor-v1")),
      );
      await page.reload();
      await expect(page.locator("#prompt")).toHaveValue("");
      await page.fill("#reply", "SHARD_ID: wrong\nSHARD_HASH: " + ticket.hash);
      await expect(page.locator("#saveVisit")).toBeDisabled();
      await page.fill(
        "#reply",
        "SHARD_ID: " +
          ticket.id +
          "\nSHARD_HASH: " +
          ticket.hash +
          "\nVERDICT: uncertain\nPERIOD_DAYS: none\nEPOCH_DAY: none\nDURATION_HOURS: none\nDEPTH_PPM: none\nEVENTS: none",
      );
      await page.screenshot({
        path: "/tmp/shard" + width + ".png",
        fullPage: true,
      });
      await page.click("#saveVisit");
      await expect(page.locator("#receipt")).toContainText("test-receipt");
      await page.click("#clearReply");
      await expect(page.locator("#reply")).toBeFocused();
      await expect(page.locator("#saved")).toBeHidden();
      await expect(page.locator("#saveVisit")).toBeDisabled();
      await page.reload();
      await expect(page.locator("#saved")).toBeHidden();
      await page.fill("#reply", "SHARD_ID: wrong");
      await page.click("#clearReply");
      await expect(page.locator("#reply")).toHaveValue("");
      await expect(page.locator("#foundReply")).toBeEmpty();
      await expect(page.locator("#clearReply")).toBeDisabled();
      expect(submitted).toBe(1);
      expect(
        await page.evaluate(() => document.body.scrollWidth),
      ).toBeLessThanOrEqual(width);
    },
  );
