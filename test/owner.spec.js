import { test, expect } from "@playwright/test";
import { owner, origin } from "../supabase/functions/_shared/access.js";
import { digest } from "../docs/core.js";
import { readFile } from "node:fs/promises";

// Isolated virtual authenticator and mocked deployment. No outbound requests.
for (const legacy of [true, false])
  test(
    "owner email link in a fresh tab, passkey enrollment and signed review, legacy helpers " +
      legacy,
    async ({ page, context }) => {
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
      let nonce,
        executed = 0,
        replay;
      const realFetch = globalThis.fetch;
      globalThis.Deno = { env: { get: () => "" } };
      globalThis.fetch = async (path, opts) => {
        const row = opts.body && JSON.parse(opts.body);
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
        throw Error("Unexpected route");
      };
      const dispatch = async (role, tool, a) => {
        executed++;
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
        let sent = 0;
        await context.route("**/*", async (route) => {
          const url = new URL(route.request().url()),
            file = url.pathname.split("/").pop() || "index.html";
          if (
            url.origin === origin &&
            [
              "agents.js",
              "index.html",
              "app.js",
              "art.js",
              "beta.js",
              "practice.js",
              "beta.json",
              "agents.html",
              "sky.css",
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
                : file.endsWith("css")
                  ? "text/css"
                  : "text/html",
            });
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
            if (msg.credential && msg.tool === "review") replay = msg;
            return route.fulfill({ json: await handle(msg) });
          }
          return route.abort();
        });
        const start = await context.newPage();
        await start.goto(origin + "/Shardwork/?owner=1");
        await start.getByLabel("Email address").fill(u.email);
        await start.getByRole("button", { name: "Send sign-in link" }).click();
        await expect(start.locator("dialog")).toContainText("Check your email");
        expect(sent).toBe(1);
        await page.goto(
          origin +
            "/Shardwork/#access_token=mock&expires_in=3600&type=magiclink",
        );
        if (legacy)
          await page.getByRole("link", { name: "Set up Face ID" }).click();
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
        expect(await page.evaluate(() => document.body.scrollWidth)).toBe(390);
      } finally {
        globalThis.fetch = realFetch;
        delete globalThis.Deno;
      }
    },
  );
