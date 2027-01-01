import { test, expect } from "./signin-fixture.js";
import {
  owner,
  origin,
  sponsor,
} from "../supabase/functions/_shared/access.js";
import { handler as sourceHandler } from "../supabase/functions/_shared/gateway.js";
import { digest } from "../docs/core.js";
import { readFile } from "node:fs/promises";

// Isolated virtual authenticator and mocked deployment. No outbound requests.
for (const legacy of [true, false])
  test(
    "owner email link in a fresh tab, passkey enrollment and signed review, legacy helpers " +
      legacy,
    async ({ page, context }) => {
      test.setTimeout(65000);
      await page.setViewportSize({ width: 390, height: 842 });
      const cdp = await context.newCDPSession(page);
      await cdp.send("WebAuthn.enable");
      await cdp.send("WebAuthn.addVirtualAuthenticator", {
        options: {
          protocol: "ctap2",
          transport: "internal",
          hasResidentKey: true,
          hasUserVerification: true,
          isUserVerified: true,
          automaticPresenceSimulation: true,
        },
      });
      const u = {
        id: crypto.randomUUID(),
        email: "owner@example.invalid",
        email_confirmed_at: new Date().toISOString(),
      };
      const root = { owner_email_hash: await digest(u.email) };
      let invitation,
        agent,
        nonce,
        executed = 0,
        replay;
      let stored, loginProof, lastUserProof;
      const seen = new Set();
      function loginCall(body, auth = "", from = origin) {
        return handler(
          new Request(
            "https://example.invalid/functions/v1/agents/owner-login",
            {
              method: "POST",
              headers: { origin: from, authorization: auth },
              body: JSON.stringify(body),
            },
          ),
        );
      }
      let handler = sourceHandler;
      const realFetch = globalThis.fetch;
      globalThis.Deno = { env: { get: () => "" } };
      if (process.env.SW_TEST_BUNDLE) {
        globalThis.Deno.serve = (fn) => (handler = fn);
        await import(process.env.SW_TEST_BUNDLE + "?legacy=" + legacy);
      }
      globalThis.fetch = async (path, opts) => {
        const row = opts.body && JSON.parse(opts.body);
        if (path.endsWith("/rpc/sw_search_admin")) {
          expect(row.op).toBe("board");
          return Response.json({
            jobs:[{display_state:"blocked"},{display_state:"working",agent:"b",kind:"live",discovery:17},
              {display_state:"queued",agent:"a",discovery:15,issued:"2027-01-01T12:10:00Z"}],
            roster:[{alias:"Dot",role:"player",status:"active",id:"a",seen:"2027-01-01T20:32:00Z"},
              {alias:"Duet",role:"player",status:"active",id:"b"}],
            search_players:[{id:"a",ceiling:50,until_at:"2027-01-02T12:00:00Z"},{id:"b",ceiling:50}],
            search_runs:[{agent:"a",launched:"2027-01-01T13:00:00Z",deadline:"2027-01-02T13:00:00Z",requested:25,saved:0}],
            activity:{worker:{screened:6,flagged:1,ends:"2027-01-02T21:00:00Z"},as_of:"2027-01-01T21:00:00Z",candidates:0,confirmed:0,members:[{agent:"a",day:"2027-01-01",reports:10}],
              days:[{day:"2027-01-01",scope:"total",shards:12,reports:14},{day:"all",scope:"claude",reports:9,shards:8},{day:"2026-12-31",scope:"claude",reports:2,shards:1}]}
          });
        }
        if (path.includes("sw_tasks?")) return Response.json([{
          parent:"lightshard-009",reasons:{clusters:[{period:4.21},{period:2.105}]}
        }]);
        if (path.endsWith("/rpc/sw_bench_dashboard"))
          return Response.json({
            blocks: 20,
            cases: 1000,
            results: ["agent", "detector"].map((method) => ({
              method,
              agent: "abc",
              name: "Finch",
              model: "Muse",
              split: "practice",
              updated: "2026-12-30T18:00:00Z",
              truth: 4,
              recovered: 2,
              negatives: 3,
              alarms: 1,
              submitted: 5,
              uncertain: 1,
              excluded: 0,
              pairs: 1,
              both_found: 0,
              extra: 1,
              companions: 1,
            })),
          });
        if (path.endsWith("/rpc/sw_curation_stats")) {
          const stats = {
            attempted: 10,
            generated: 9,
            rework: 1,
            ready: 8,
            failed: 1,
            approved: 0,
            published: 0,
            scheduled: 0,
            duplicates: 0,
            rejected: 0,
            running: 0,
          };
          return Response.json({
            totals: stats,
            batches: ["Finch10"],
            breakdown: [{ ...stats, source: "Kepler", difficulty: "easy" }],
            recent: [
              {
                attempt_id: "fa28db14",
                status: "failed",
                source: "TESS",
                kind: "candidate",
                difficulty: "hard",
                created_at: "2026-12-30",
                curator: "Finch",
                detail: "Check coverage.",
              },
              {
                id: "lightshard-010",
                status: "rework",
                source: "Kepler",
                kind: "calibration",
                difficulty: "easy",
                created_at: "2026-12-30",
                curator: "Finch",
                detail: "Check aliases.",
              },
            ],
          });
        }
        if (path.endsWith("/rpc/sw_study_inbox"))
          return Response.json({
            received: 1,
            expected: 3,
            team: [{ name: "A" }, { name: "B" }, { name: "C" }],
            reports: null,
          });
        if (path.includes("sw_agent_log")) return Response.json([{}]);
        if (row?.nonce?.startsWith("used:")) {
          if (seen.has(row.nonce))
            return Response.json({ code: "23505" }, { status: 409 });
          seen.add(row.nonce);
          return Response.json([row]);
        }
        if (path.endsWith("/rpc/sw_limit")) return Response.json(true);
        if (path.includes("sw_root?") && opts.method === "GET")
          return Response.json([root]);
        if (path.endsWith("/auth/v1/admin/users/" + u.id))
          return Response.json(u);
        if (
          path.includes("sw_challenges") &&
          row?.nonce?.startsWith("device:")
        ) {
          stored = row;
          return Response.json([row]);
        }
        if (path.includes("sw_challenges?nonce=eq.device%3A")) {
          const ok =
            stored &&
            decodeURIComponent(path).includes(stored.nonce) &&
            stored.expires === "infinity" &&
            path.includes("expires=gt.");
          const result = ok ? [stored] : [];
          if (ok && opts.method === "DELETE") stored = null;
          return Response.json(result);
        }
        if (path.includes("sw_challenges") && opts.method === "POST") {
          nonce = row;
          return Response.json([row]);
        }
        if (path.includes("sw_challenges") && opts.method === "DELETE") {
          const ok =
            nonce &&
            path.includes(nonce.nonce) &&
            path.includes(nonce.action_hash);
          if (ok) nonce = null;
          return Response.json(ok ? [{}] : []);
        }
        if (path.includes("sw_root") && opts.method === "PATCH") {
          Object.assign(root, row);
          return Response.json([{}]);
        }
        if (path.includes("sw_invites") && opts.method === "POST") {
          invitation = row;
          return Response.json([row]);
        }
        if (path.includes("sw_invites?select=")) {
          expect(path).not.toMatch(/hash|sponsor|\*/);
          const { hash, sponsor, ...safe } = invitation;
          return Response.json([
            safe,
            {
              ...safe,
              name: "Old invite",
              expires: "2000-01-01T00:00:00Z",
              redeemed: null,
            },
          ]);
        }
        if (path.includes("sw_shards?status=in."))
          return Response.json([
            { id: "lightshard-010", status: "draft", kind: "calibration" },
            {
              id: "lightshard-011",
              status: "draft",
              kind: "candidate",
              sw_curations: [{ state: "ready" }],
            },
            {
              id: "lightshard-012",
              status: "draft",
              kind: "calibration",
              sw_curations: { state: "ready", archived_at: "2026-12-30" },
            },
          ]);
        if (
          path.includes("sw_shards?select=") ||
          path.includes("sw_registry?") ||
          path.includes("sw_tasks?")
        )
          return Response.json([]);
        if (path.includes("sw_agents?select=")) {
          expect(path).not.toMatch(/invite|sponsor|\*/);
          return Response.json(agent ? [agent] : []);
        }
        throw Error("Unexpected route");
      };
      const dispatch = async (role, tool, a) => {
        executed++;
        if (a.id === "lightshard-010")
          return { shard: { id: a.id, status: "draft", hash: "abc" } };
        return { reviewed: a.id };
      };
      const handle = (msg) =>
        owner(new Request(origin), msg, u, root, dispatch);
      try {
        if (legacy)
          await context.addInitScript(() => {
            PublicKeyCredential.parseCreationOptionsFromJSON = undefined;
            PublicKeyCredential.parseRequestOptionsFromJSON = undefined;
            PublicKeyCredential.prototype.toJSON = undefined;
          });
        let sent = 0,
          signedInvites = 0,
          activations = 0,
          checks = 0;
        await context.route("**/*", async (route) => {
          const url = new URL(route.request().url()),
            file = url.pathname.split("/").pop() || "index.html";
          if (
            url.origin === origin &&
            [
              "agents.js",
              "owner-activity.js", "owner-activity.css",
              "turnstile.js",
              "clipboard.js",
              "passkeys.js",
              "index.html",
              "app.js",
              "review-notes.js","labels.js","navigation.css",
              "news.js",
              "sky-news.json",
              "return-reply.js",
              "participate.js",
              "credit.js",
              "visitor.css",
              "art.js",
              "beta.js",
              "practice.js",
              "beta.json",
              "agents.html",
              "sky.css",
              "controls.css",
              "mark.svg",
              "core.js",
              "config.js",
            ].includes(file)
          ) {
            const body =
              file === "config.js"
                ? 'export const url=location.origin,publishable="mock"'
                : await readFile("docs/" + file);
            return route.fulfill({
              body,
              contentType: file.endsWith(".js")
                ? "text/javascript"
                : file.endsWith(".svg")
                  ? "image/svg+xml"
                  : file.endsWith("css")
                    ? "text/css"
                    : "text/html",
            });
          }
          if (url.origin === origin && file === "owner-login") {
            const input = route.request().postDataJSON();
            const result = await loginCall(
              input,
              route.request().headers().authorization || "",
            );
            const json = await result.json();
            if (input.action === "finish") {
              loginProof = input;
              expect(json.access_token).toBeUndefined();
            }
            if (input.action === "user")
              lastUserProof = route.request().headers().authorization;
            if (input.action === "start" && result.ok) {
              expect(json.options.userVerification).toBe("required");
              expect(JSON.stringify(json)).not.toContain(u.id);
              expect(JSON.stringify(json)).not.toContain(root.passkey.id);
            }
            return route.fulfill({ status: result.status, json });
          }
          if (url.origin === origin && file === "otp") {
            expect(url.searchParams.get("redirect_to")).toBe(
              origin + "/Shardwork/",
            );
            sent++;
            return route.fulfill({ json: {} });
          }
          if (
            url.origin === origin &&
            file === "intake" &&
            route.request().postDataJSON()?.action === "setup_status"
          ) {
            return route.fulfill({ json: { needs_enrollment: !legacy } });
          }
          if (url.origin === origin && file === "intake")
            return route.fulfill({
              json: { shard: null, history: [], entries: [] },
            });
          if (url.origin === origin && file === "user")
            return route.fulfill({ json: u });
          if (url.origin === origin && file === "admin") {
            const msg = route.request().postDataJSON();
            const auth = route.request().headers().authorization;
            if (auth?.startsWith("Bearer swowner_")) {
              expect(msg.credential).toBeUndefined();
              const r = await handler(
                new Request(url, {
                  method: "POST",
                  headers: { authorization: auth, origin },
                  body: route.request().postData(),
                }),
              );
              return route.fulfill({ status: r.status, json: await r.json() });
            }
            if (msg.credential && msg.tool === "invite") signedInvites++;
            if (msg.credential && msg.tool === "review") replay = msg;
            try {
              return route.fulfill({ json: await handle(msg) });
            } catch (e) {
              if (e.message !== "Check passkey enrollment") throw e;
              return route.fulfill({ status: 400, json: { error: e.message } });
            }
          }
          if (url.origin === origin && file === "access") {
            const { tool, args } = route.request().postDataJSON();
            const auth = route.request().headers().authorization;
            if (auth?.startsWith("Bearer swowner_")) {
              const req = new Request(url, {
                method: "POST",
                headers: { authorization: auth, origin },
                body: route.request().postData(),
              });
              const { read } = await import(
                "../supabase/functions/_shared/server.js"
              );
              await read(req);
              expect((await sponsor(req)).id).toBe(u.id);
            }
            expect(tool).toBe("redeem_invite");
            activations++;
            expect(await digest(args.invite)).toBe(invitation.hash);
            expect(invitation.sponsor).toBe(u.id);
            expect([
              args.name,
              args.model,
              args.family,
              invitation.role,
            ]).toEqual(["Finch", "Muse Spark 1.3", "Meta", "curator"]);
            invitation.redeemed = new Date().toISOString();
            agent = {
              id: crypto.randomUUID(),
              name: args.name,
              model: args.model,
              family: args.family,
              role: invitation.role,
              wing: invitation.wing,
              rev: 1,
              status: "active",
              created_at: invitation.redeemed,
            };
            return route.fulfill({
              json: {
                agent: agent.id,
                role: agent.role,
                token: "test-only-minted",
              },
            });
          }
          if (url.origin === origin && file === "whoami") {
            if (legacy && !checks++)
              return route.fulfill({ status: 503, json: { error: "Offline" } });
            expect(route.request().headers().authorization).toBe(
              "Bearer test-only-minted",
            );
            return route.fulfill({
              json: {
                ...agent,
                agent: agent.id,
                scope: ["shard:generate", "candidate:read"],
                expires_at: Math.floor(Date.now() / 1000) + 604800,
                tools: ["shard.generate.v1", "whoami.v1"],
              },
            });
          }
          return route.abort();
        });
        const start = await context.newPage();
        await start.goto(origin + "/Shardwork/?owner=1");
        await start.getByLabel("Email address").fill(u.email);
        await start.getByRole("button", { name: "Send email code" }).click();
        await expect(start.locator("dialog")).toContainText("Check your email");
        expect(sent).toBe(1);
        await page.goto(
          origin +
            "/Shardwork/#access_token=mock&expires_in=3600&type=magiclink",
        );
        if (legacy)
          await page.getByRole("link", { name: "Owner dashboard" }).click();
        await expect(page).toHaveURL(/agents.html\?owner=1/);
        await expect(page.locator("#player")).toBeHidden();
        await expect(page.locator("#enroll")).toBeEnabled();
        expect(page.url()).not.toContain("access_token");
        await page.locator("#enroll").click();
        await expect(page.locator("#out h2")).toHaveText("Passkey registered");
        expect((await page.locator("pre").innerText()).split("\n").length).toBe(
          8,
        );
        expect(root.recovery.length).toBe(8);
        await expect(handle({ tool: "enroll" })).rejects.toThrow();
        await page.locator("#clear").click();
        await page.getByText("Review and manage Shardwork").click();
        await page.locator("#field-id").fill("lightshard-test");
        await page.locator("#confirm").click();
        await expect(page.locator("pre")).toContainText("reviewed");
        expect(executed).toBe(1);
        await expect(handle(replay)).rejects.toThrow(/consumed/);
        if (legacy) {
          await page.reload();
          await expect(page.locator("h1")).toHaveText("Owner dashboard");
          await page.locator("#curatorSetup > summary").click();
          await page
            .getByRole("button", { name: "Add curator", exact: true })
            .click();
          await page
            .getByRole("button", { name: "Retry verification" })
            .click();
          await expect(page.locator("#out h2")).toHaveText("Finch is active");
          await expect(page.locator("#out")).toContainText(
            "Muse Spark 1.3 · Meta",
          );
          await expect(page.locator("#out")).not.toContainText(
            "test-only-minted",
          );
          await expect(page.locator("#out")).not.toContainText(
            "Invitation ready",
          );
          expect(signedInvites).toBe(1);
          expect(activations).toBe(1);
          expect(
            await page.evaluate(
              () =>
                JSON.stringify(localStorage) + JSON.stringify(sessionStorage),
            ),
          ).not.toContain("test-only-minted");
          await context.grantPermissions(["clipboard-read", "clipboard-write"]);
          await page.getByRole("button", { name: "Copy first task" }).click();
          const task = await page.evaluate(() =>
            navigator.clipboard.readText(),
          );
          expect(task).toContain("shard.generate.v1");
          expect(task).not.toContain("test-only-minted");
        } else {
          await page.selectOption("#action", "invite");
          await expect(page.locator("#field-sponsor")).toHaveValue(u.id);
          await page.fill("#field-name", "Finch");
          await page.fill("#field-model", "Muse Spark 1.3");
          await page.selectOption("#field-family", "Meta");
          await page.locator("#confirm").click();
          const heading = page.locator("#out h2"),
            out = page.locator("#out");
          await expect(heading).toHaveText("Invitation ready");
          await page
            .getByRole("button", { name: "Redeem and activate" })
            .click();
          await expect(heading).toHaveText("Agent token issued");
          await expect(out).not.toContainText("test-only-minted");
          await page.getByRole("button", { name: "Check connection" }).click();
          await expect(heading).toHaveText("Connection verified");
          await expect(out).toContainText("shard:generate");
          await expect(out).toContainText("whoami.v1");
          await page.locator("#agentStatus").click();
          await expect(heading).toHaveText("Agent status");
          await expect(out).toContainText("Finch · curator · active");
          await expect(out).toContainText("Finch · curator · redeemed");
          await expect(out).toContainText("Old invite · curator · expired");
          await expect(out).not.toContainText(invitation.hash);
          await expect(out).not.toContainText("test-only-minted");
        }
        await page.locator("#queue").click();
        await expect(page.locator("#out")).toContainText(
          "Drafts to review · 1",
        );
        await expect(page.locator("#out")).toContainText("Research review · 1");
        await expect(page.locator("#out")).not.toContainText("lightshard-012");
        await page
          .locator(".queueItem")
          .filter({ hasText: "lightshard-010" })
          .getByRole("button", { name: "Review", exact: true })
          .click();
        await page
          .getByRole("button", { name: "Open approval checklist" })
          .click();
        await expect(page.locator("#field-id")).toHaveValue("lightshard-010");
        await expect(page.locator("#field-hash")).toHaveValue("abc");
        await expect(page.locator("#field-selection")).not.toBeChecked();
        expect(executed).toBe(2);
        // Erase the original email session, keeping the enrolled platform passkey.
        await page.evaluate(() => sessionStorage.clear());
        await page.goto(
          origin +
            "/Shardwork/" +
            (legacy ? "?owner=1" : "agents.html?owner=1"),
        );
        await page
          .getByRole("button", { name: "Sign in with Face ID" })
          .click();
        await page.locator("#curatorSetup > summary").click();
        await expect(page.locator("#addCurator")).toBeVisible();
        await expect(page.locator("#status")).toContainText(u.email);
        expect(sent).toBe(1);
        expect(stored.expires).toBe("infinity");
        expect((await loginCall(loginProof)).status).toBe(401);
        expect(
          (await loginCall({ action: "user" }, lastUserProof)).status,
        ).toBe(401);
        const fresh = async () =>
          page.evaluate(async () => {
            const m = await import("./passkeys.js?v=device1");
            const s = await m.loadSession();
            if (s.key.extractable)
              throw Error("Device key must stay non-exportable");
            return m.authorization(s, "owner-login", { action: "user" });
          });
        const auth = await fresh();
        expect((await loginCall({ action: "logout" }, auth)).status).toBe(401);
        expect(
          (await loginCall({ action: "user" }, auth, "https://example.invalid"))
            .status,
        ).toBe(401);
        expect((await loginCall({ action: "user" }, auth)).status).toBe(200);
        const original = root.passkey;
        root.passkey = null;
        expect(
          (await loginCall({ action: "user" }, await fresh())).status,
        ).toBe(401);
        root.passkey = original;
        u.banned_until = new Date(Date.now() + 60000).toISOString();
        expect(
          (await loginCall({ action: "user" }, await fresh())).status,
        ).toBe(401);
        delete u.banned_until;
        // The new tab has no virtual authenticator and cannot request another passkey.
        const reopened = await context.newPage();
        await reopened.setViewportSize({ width: 390, height: 842 });
        await reopened.addInitScript(() => {
          navigator.credentials.get = async () => {
            throw Error("Unexpected second passkey prompt");
          };
        });
        await reopened.goto(origin + "/Shardwork/?owner=1");
        await expect(reopened.locator("#curatorSetup > summary")).toBeVisible();
        await expect(reopened.locator("#addCurator")).toBeHidden();
        await expect(reopened.locator("#today")).toContainText("1 blocked");
        await expect(reopened.locator(".researchCards")).toHaveCSS("display","grid");
        await expect(reopened.locator(".researchCard .activityPair b").first()).toHaveCSS("white-space","nowrap");
        for (const width of [320,390]) {
          await reopened.setViewportSize({width,height:842});
          expect(await reopened.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
          expect(await reopened.locator("#researchNow .activityPair b").evaluateAll(links=>links.every(el=>el.offsetHeight<30 && el.scrollWidth<=el.clientWidth))).toBe(true);
        }
        await expect(reopened.locator("#researchNow")).toContainText("1 working");
        await expect(reopened.locator("#researchNow")).toContainText("Stars screened6");
        await expect(reopened.locator("#researchNow")).toContainText("Flagged for blind review1");
        await expect(reopened.locator('[data-state=Queued]')).toContainText("10 saved today");
        await expect(reopened.locator('[data-state=Working]')).toContainText("Duet");
        await reopened.locator(".reportsLink").click();
        const activity = reopened.locator("#researchHistory");
        await expect(activity.locator(".reportStats strong")).toHaveText(["12","14"]);
        await reopened.screenshot({path:"/tmp/daily-ui.png"});
        await activity.getByLabel("Report source").selectOption("claude");
        await activity.getByText("All time",{exact:true}).click();
        await expect(activity.locator(".reportStats strong")).toHaveText(["8","9"]);
        await activity.locator("input").fill("2026-12-31");
        await expect(activity.locator(".reportStats strong")).toHaveText(["1","2"]);
        await reopened.locator("#quick").evaluate(e=>e.scrollIntoView());
        await expect(reopened.locator("#today")).toContainText("2 ready for review");
        await expect(reopened.locator("#today")).toContainText("1 follow-up");
        await reopened.screenshot({ path: "/tmp/sw-admin.png" });
        await reopened.locator("#curatorSetup > summary").click();
        await expect(reopened.locator("#addCurator")).toBeVisible();
        const before = activations;
        await reopened.locator("#addCurator").click();
        await expect(reopened.locator("#out h2")).toHaveText("Finch is active");
        expect(activations).toBe(before + 1);
        await reopened.locator("#owner > summary").click();
        await reopened.locator("#studyInbox").click();
        await expect(reopened.locator("#out")).toContainText("1 of 3 reports");
        await expect(reopened.locator("#out")).toContainText(
          "Reports stay blind",
        );
        await reopened.locator("#benchmarks").click();
        await expect(reopened.locator("#out")).toContainText(
          "Practice · 5 / 200 submitted",
        );
        await expect(reopened.locator("#out")).toContainText("25-day detector");
        await expect(reopened.locator("#benchmarks")).toHaveAttribute(
          "aria-pressed",
          "true",
        );
        await expect(reopened.locator("#studyInbox")).toHaveAttribute(
          "aria-pressed",
          "false",
        );
        await expect(reopened.locator("#out")).toContainText("2 / 4 (50.0%)");
        expect(
          await reopened.evaluate(() => document.documentElement.scrollWidth),
        ).toBe(390);
        await reopened.locator("#curations").click();
        await expect(reopened.locator("#out h2")).toHaveText(
          "Curator dashboard",
        );
        await expect(reopened.locator("#out")).toContainText(
          "Kepler · easy · 9 of 10 saved",
        );
        await reopened.getByLabel("Curator batch").selectOption("Finch10");
        await expect(reopened.locator("#out p").first()).toContainText(
          "Finch10",
        );
        await reopened
          .getByLabel("Filter attempts by outcome")
          .selectOption("rework");
        await expect(reopened.locator(".runRow")).toHaveCount(1);
        await expect(reopened.locator(".runRow")).toContainText(
          "Check aliases.",
        );
        await expect(
          reopened.getByRole("button", { name: "Copy 10-shard test prompt" }),
        ).toBeVisible();
        expect(
          await reopened.evaluate(() => document.documentElement.scrollWidth),
        ).toBe(390);
        await reopened.locator("#queue").click();
        await expect(reopened.locator("#out")).toContainText(
          "Drafts to review",
        );
        await expect(reopened.locator("#out")).toContainText("4.21000 days");
        await expect(reopened.locator("#out summary").filter({hasText:"Raw record"})).toBeVisible();
        const later = await fresh();
        await reopened.locator("#signOutOwner").click();
        await expect(reopened.locator("#faceID")).toBeEnabled();
        await expect(page.locator("#faceID")).toBeEnabled();
        expect(stored).toBeNull();
        expect((await loginCall({ action: "user" }, later)).status).toBe(401);
        expect(sent).toBe(1);
        expect(
          await page.evaluate(() => sessionStorage.getItem("sw")),
        ).toBeNull();
        expect(await page.evaluate(() => document.body.scrollWidth)).toBe(390);
      } finally {
        globalThis.fetch = realFetch;
        delete globalThis.Deno;
      }
    },
  );
