import { test, expect } from "./signin-fixture.js";
import rows from "../docs/beta.json" with { type: "json" };
import { prepare, template } from "../docs/core.js";
import { reviewReply } from "../docs/return-reply.js";

const s = rows.find((x) => x.id === "lightshard-005");
const sample = [
  "Opening progress update.",
  ...Object.entries({
    ...template(s),
    VERDICT: "variable",
    BRIGHTEST_EPOCH: "A",
    FAINTEST_EPOCH: "F",
    RANKING_BRIGHT_TO_FAINT: "A > B > C > D > E > F",
    CHANGE_MAGNITUDES: "2.1 (estimate from clipped images)",
    CONFIDENCE: "70",
    EVIDENCE: "Six measurements.",
    RECOGNITION: "no",
    MODEL: "Test model",
    TIMESTAMP_UTC: "unknown",
  }).map(([k, v]) => k + ": " + v),
].join("\n");
test("numeric notes survive without allowing ranges, duplicates or incomplete answers", () => {
  const { parsed } = reviewReply(s, sample);
  expect(parsed.CHANGE_MAGNITUDES).toBe(2.1);
  expect(parsed.EVIDENCE).toContain("(estimate from clipped images)");
  for (const bad of [
    sample.replace("2.1 (", "2.1–3.4 ("),
    sample + "\nSHARD_HASH: " + s.hash,
    sample.replace("EVIDENCE:", "OMITTED:"),
    sample.replace("2.1 (", "-2.1 ("),
  ])
    expect(() => reviewReply(s, bad)).toThrow();
});
async function home(page, daily = null) {
  const calls = [];
  await page.route("https://**/*", (route) => {
    const req = route.request();
    if (req.url().endsWith("/intake")) {
      calls.push(req.postDataJSON().action);
      return route.fulfill({
        json: { shard: daily, entries: [], history: [] },
        headers: { "Access-Control-Allow-Origin": "*" },
      });
    }
    return route.abort();
  });
  await page.goto("http://127.0.0.1:4173/");
  await expect(page.locator("#research")).toBeEnabled();
  return calls;
}
for (const width of [320, 390, 1280])
  test(
    "Paste, match and review before local save " + width,
    async ({ page }) => {
      await page.setViewportSize({ width, height: 880 });
      const calls = await home(page);
      await page.fill("#reply", sample.replace(s.hash, "a".repeat(64)));
      await expect(page.locator("#reviewActions button")).toHaveCount(0);
      await page.fill("#reply", sample);
      await expect(page.locator("#foundReply")).toContainText(s.id);
      await page.click("#reviewActions button");
      await expect(page.locator("#replyReview")).toContainText(
        "estimate from clipped images",
      );
      await expect(page.locator("#mode")).toHaveText("Practice");
      expect(
        await page.evaluate(() => localStorage.getItem("sw-demo")),
      ).toBeNull();
      expect(await page.evaluate(() => document.body.scrollWidth)).toBe(width);
      await page.click("#send");
      await expect(page.locator("#result")).toContainText("2.1 mag");
      const entries = await page.evaluate(() =>
        JSON.parse(localStorage.getItem("sw-demo")),
      );
      expect(entries.length).toBe(1);
      expect(entries[0].parsed.SHARD_HASH).toBe(s.hash);
      expect(entries[0].parsed.EVIDENCE).toContain(
        "estimate from clipped images",
      );
      expect(calls).toEqual(["home"]);
    },
  );
test("An open identical daily shard requires a deliberate choice and submission", async ({
  page,
}) => {
  const calls = await home(page, {
    ...(await prepare(s)),
    closes: new Date(Date.now() + 3600000).toISOString(),
  });
  await page.fill("#reply", sample);
  await expect(page.locator("#reviewActions button")).toHaveCount(2);
  await page.getByText("Review daily research →").click();
  await expect(page.locator("#mode")).toHaveText("Research");
  await expect(page.locator("#model")).toHaveValue("Test model");
  expect(calls).toEqual(["home"]);
});
test("Community replies are checked in their original session before any submit", async ({
  page,
}) => {
  const id = crypto.randomUUID(),
    hash = "2".repeat(64);
  await home(page);
  const visits = [];
  await page.route("**/research-api/visitor", (route) => {
    visits.push(route.request().postDataJSON().op);
    return route.fulfill({
      json: {
        id,
        hash,
        status: "open",
        data: "0,1\n1,2\n",
        span: 1,
        samples: 2,
        expires: new Date(Date.now() + 3600000).toISOString(),
      },
    });
  });
  await page.evaluate(() =>
    localStorage.setItem("sw-visitor-v1", "f".repeat(64)),
  );
  const raw = [
    "SHARD_ID: " + id,
    "SHARD_HASH: " + hash,
    "VERDICT: uncertain",
    "PERIOD_DAYS: none",
    "EPOCH_DAY: none",
    "DURATION_HOURS: none",
    "DEPTH_PPM: none",
    "EVENTS: none",
  ].join("\n");
  await page.fill("#reply", "Before the reply\n" + raw);
  await expect(page.locator("#reply")).toHaveValue("Before the reply\n" + raw);
  await expect(page.locator("#saveVisit")).toBeEnabled();
  expect(visits).toEqual(["resume"]);
  expect(page.url()).not.toContain(id);
});
for (const mode of ["link", "code", "other email"])
  test("Community transit credit via " + mode, async ({ page, context }) => {
    const id = crypto.randomUUID(),
      hash = "3".repeat(64),
      receipt = crypto.randomUUID();
    const email = "observer@example.invalid";
    let ticket = {
      id,
      hash,
      status: "open",
      number: 12,
      data: "0,1\n1,2\n2,1\n",
      samples: 3,
      span: 2,
      expires: new Date(Date.now() + 3600000).toISOString(),
    };
    const claims = [],
      visits = [],
      verified = [];
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.route("https://**/*", (route) => {
      const req = route.request(),
        path = new URL(req.url()).pathname,
        body = req.postDataJSON();
      const reply = (json) =>
        route.fulfill({
          json,
          headers: { "Access-Control-Allow-Origin": "*" },
        });
      if (path.endsWith("/intake"))
        return reply({ entries: [], history: [], shard: null });
      if (path.endsWith("/visitor")) {
        visits.push(body);
        if (body.op === "submit")
          ticket = {
            status: "saved",
            receipt,
            verdict: "transit",
            number: 12,
            id,
            goal: 3,
            received: 1,
          };
        return reply(ticket);
      }
      if (path === "/auth/v1/otp") {
        expect(body.email).toBe(email);
        expect(body.gotrue_meta_security.captcha_token).toBe("local-test");
        return reply({});
      }
      if (path === "/auth/v1/verify") {
        verified.push(body);
        return reply({ access_token: "fake-session" });
      }
      if (path === "/auth/v1/user")
        return reply({
          email: mode === "other email" ? "wrong@example.invalid" : email,
          email_confirmed_at: "2027-01-01",
        });
      if (path.endsWith("/sw_guest_credit_claim")) {
        expect(req.headers().authorization).toBe("Bearer fake-session");
        claims.push(body);
        return reply({
          linked: receipt,
          contributions: [
            { receipt, number: 12, saved: "2027-01-01" },
            { receipt: crypto.randomUUID(), number: 7, saved: "2026-12-31" },
          ],
        });
      }
      return route.abort();
    });
    await page.addInitScript(
      () =>
        (window.turnstile = {
          render: (_, opts) => {
            queueMicrotask(() => opts.callback("local-test"));
            return "x";
          },
          remove: () => {},
        }),
    );
    await page.goto("http://127.0.0.1:4173/");
    await expect(page.locator("#research")).toBeEnabled();
    expect(visits).toHaveLength(0);
    await page.click("#copyVisit");
    await expect(page.locator("#copyVisit")).toContainText("012");
    const raw = [
      "SHARD_ID: " + id,
      "SHARD_HASH: " + hash,
      "VERDICT: transit",
      "PERIOD_DAYS: 1",
      "EPOCH_DAY: 0",
      "DURATION_HOURS: 2",
      "DEPTH_PPM: 120",
      "EVENTS: 3",
    ].join("\n");
    await page.fill("#reply", raw.replace("EVENTS: 3", "EVENTS: 2"));
    await expect(page.locator("#saveVisit")).toBeDisabled();
    await page.fill("#reply", "Private preface\n" + raw + "\nEnd.");
    await page.click("#saveVisit");
    await expect(page.locator("#progress")).toContainText("unverified lead");
    expect(visits[1].raw).toBe(raw);
    await page.click("#creditOffer summary");
    await page.fill("#creditEmail", email);
    await page.click("#sendCredit");
    await expect(page.locator("#creditStatus")).toContainText(
      "Check your email",
    );
    expect(claims).toHaveLength(0);
    if (mode === "code") {
      await page.fill("#creditCode", "12345678");
      await page.click("#redeemCredit");
    } else {
      await page.goto(
        "http://127.0.0.1:4173/?from=email#credit_verify=local-test",
      );
      await expect(page.locator("#creditMessage")).toContainText(receipt);
      expect(page.url()).not.toContain("local-test");
      expect(verified).toHaveLength(0);
      await page.click("#confirmCredit");
    }
    if (mode === "other email") {
      await expect(page.locator("#creditMessage")).toContainText("mismatch");
      expect(claims).toHaveLength(0);
      return;
    }
    await expect(page.locator("#creditTitle")).toContainText(
      "Email verified · Shard 012",
    );
    await expect(page.locator("#creditList li")).toHaveCount(2);
    expect(claims).toEqual([{ received: receipt, proof: visits[0].session }]);
    expect(verified).toEqual([
      mode === "code"
        ? { email, token: "12345678", type: "email" }
        : { token_hash: "local-test", type: "email" },
    ]);
    const stored = await page.evaluate(() =>
      JSON.stringify([localStorage, sessionStorage]),
    );
    expect(stored).not.toContain(email);
    expect(stored).not.toContain("fake-session");
  });
