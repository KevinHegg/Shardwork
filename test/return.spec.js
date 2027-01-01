import { digest } from "../docs/core.js";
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
      await expect(page.locator("#foundReply")).toContainText("70 out of 100");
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
test("Community replies are matched before any submit", async ({
  page,
}) => {
  const id = crypto.randomUUID(),
    hash = "2".repeat(64);
  await home(page);
  const visits = [];
  await page.route("**/rest/v1/rpc/sw_community", async (route) => {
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
  expect(visits.filter((op) => op !== "resume")).toEqual(["match"]);
  expect(page.url()).not.toContain(id);
});
for (const mode of ["link", "code", "other email"])
  test("Community transit credit via " + mode, async ({ page, context }) => {
    const id = crypto.randomUUID(),
      hash = await digest("0,1\n1,2\n2,1\n"),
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
      if (path.endsWith("/sw_pack")) {
        visits.push(body);
        return reply({ results: [ticket] });
      }
      if (path.endsWith("/sw_community")) {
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
      if (path.endsWith("/sw_credit_device")) {
        if (body.action!=="connect")return reply({masked:"o•••@example.invalid",total:2,expires:new Date(Date.now()+1800000).toISOString()});
        expect(req.headers().authorization).toBe("Bearer fake-session");
        claims.push(body);
        return reply({
          device:"f".repeat(64),remember:false,masked:"o•••@example.invalid",total:2,expires:new Date(Date.now()+1800000).toISOString(),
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
    expect(claims).toEqual([{ action:"connect",remember:false,received: [receipt], proof: visits[0].session }]);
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
test("An older curve can be returned in a clean browser with optional AI labels", async ({
  page,
}) => {
  const id = crypto.randomUUID(),
    hash = "a".repeat(64),
    requests = [];
  await home(page);
  await expect(page.locator("nav")).not.toContainText("Practice");
  await page.route("**/rpc/sw_community", (route) => {
    const body = route.request().postDataJSON();
    requests.push(body);
    return route.fulfill({
      json:
        body.op === "match"
          ? {
              status: "open",
              id,
              hash,
              number: 8,
              samples: 600,
              span: 30,
              expires: new Date(Date.now() + 3600000).toISOString(),
            }
          : {
              status: "saved",
              id,
              number: 8,
              verdict: "transit",
              receipt: "test-credit",
              catalog: {source:"TESS EB",category:"binary",days:2.0001,reported:2,relation:"period"},
            },
    });
  });
  const reply = [
    "SHARD_ID: " + id,
    "SHARD_HASH: " + hash,
    "VERDICT: transit",
    "PERIOD_DAYS: 2",
    "EPOCH_DAY: 0.34",
    "DURATION_HOURS: 2",
    "DEPTH_PPM: 220",
    "EVENTS: 11",
  ].join("\n");
  await page.fill("#reply", reply);
  await expect(page.locator("#saveVisit")).toBeEnabled();
  await expect(page.locator("#foundReply")).not.toContainText("0.022% (220 ppm)");
  await page.click("#modelInfo summary");
  await page.fill("#visitProvider", "Anthropic");
  await page.fill("#visitModel", "Claude Opus 5.6");
  await page.click("#saveVisit");
  await expect(page.locator("#receipt")).toContainText("test-credit");
  await expect(page.locator("#summary")).toContainText("Known eclipsing binary");
  await expect(page.locator("#progress")).toContainText("2.0001 days");
  await expect(page.locator("#progress")).toContainText("0.022% (220 ppm)");
  await expect(page.locator("#creditOffer summary")).toContainText("this review");
  expect(requests.map((x) => x.op)).toEqual(["match", "submit"]);
  expect(requests[1].model_info).toEqual({
    provider: "Anthropic",
    model: "Claude Opus 5.6",
  });
  expect(requests[1].fingerprint).toBe(hash);
  expect(requests[0].session).toBe(requests[1].session);
});
test("Public plate cutouts travel between two browsers without sharing storage or account data", async ({
  page,
  context,
  browser,
}) => {
  const other = await browser.newContext(),
    dest = await other.newPage();
  try {
    const id = crypto.randomUUID(),
      hash = s.hash,
      calls = [];
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    for (const t of [page, dest]) {
      await t.setViewportSize({ width: 360, height: 800 });
      await home(t);
      await t.route("**/rpc/sw_{community,pack}", (route) => {
        const b = route.request().postDataJSON();
        calls.push(b);
        const result = b.op === "submit"
              ? {
                  id,
                  number: "P005",
                  kind: "plates",
                  receipt: "photo-1",
                  status: "saved",
                  verdict: "transient-outburst",
                }
              : {
                  id,
                  number: "P005",
                  status: "open",
                  kind: "plates",
                  hash,
                  samples: 6,
                  expires: new Date(Date.now() + 100000).toISOString(),
                };
        return route.fulfill({json: b.op === "start" ? { results: [result] } : result});
      });
    }
    if (!(await page.locator("#taskOptions").evaluate(e => e.open))) await page.click("#taskOptions summary");
  await page.click("#plates");
    expect(calls).toHaveLength(0);
    await page.click("#copyVisit");
    await expect(page.locator("#copyVisit")).toContainText("P005");
    const prompt = await page.locator("#prompt").inputValue();
    expect(prompt.match(/sw-plates\//g)).toHaveLength(6);
    expect(prompt).not.toContain(calls[0].session);
    const reply = [
      "SHARD_ID: " + id,
      "SHARD_HASH: " + hash,
      "VERDICT: variable",
      "TARGET_VERIFIED: yes",
      "RANKING_BRIGHT_TO_FAINT: A>B>C>D>E>F",
      "CONFIDENCE: 71",
      "PROVIDER: Test",
      "MODEL: Test Model",
      "EFFORT_OR_MODE: unknown",
    ].join("\n");
    await dest.fill("#reply", reply.replace("A>B", "B>B"));
    await expect(dest.locator("#foundReply")).toContainText("Rank each image");
    await dest.fill("#reply", reply);
    const preview = dest.locator("#foundReply");
    await expect(preview).toContainText("Matched Shard P005");
    await dest.fill("#reply", reply.replace("variable", "transient-outburst").replace("CONFIDENCE: 71", "CONFIDENCE: 84").replace("A>B>C>D>E>F", "B>C>D>E>F>A"));
    await expect(dest.locator("#saveVisit")).toBeEnabled();
    await expect(preview).not.toContainText("Possible temporary brightening");
    await expect(preview).not.toContainText("84 out of 100");
    await dest.locator("#returnBox").screenshot({path:"/tmp/guide-return.png"});
    await dest.click("#replyGuide summary");
    await expect(dest.locator("#replyGuide")).toContainText("transient-outburst");
    await expect(dest.locator("#replyGuide")).toContainText("parts per million");
    expect(await dest.evaluate(() => document.body.scrollWidth)).toBe(360);
    await dest.click("#replyGuide summary");
    await expect(dest.locator("#modelInfo")).toContainText("Test Model");
    await dest.click("#saveVisit");
    expect(calls.at(-1).session).not.toBe(calls[0].session);
    expect(calls.at(-1).model_info).toEqual({
      provider: "Test",
      model: "Test Model",
    });
    expect(calls.at(-1).kind).toBe("plates");
    await expect(dest.locator("#receipt")).toContainText("photo-1");
    await expect(dest.locator("#summary")).toContainText("Possible temporary brightening");
    await expect(dest.locator("#progress")).toContainText("a temporary event");
    await expect(dest.locator("#progress")).toContainText("B → C → D → E → F → A");
    await expect(dest.locator("#progress")).toContainText("84 out of 100");
    await expect(dest.locator("#progress")).not.toContainText("84%");
    await expect(dest.locator("#creditOffer")).toBeVisible();
    for (const t of [page, dest])
      expect(await t.evaluate(() => document.body.scrollWidth)).toBe(360);
  } finally {
    await other.close();
  }
});
