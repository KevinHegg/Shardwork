// Keep login tests offline. Page routes take priority over the owner test's
// catch-all context route, including in newly opened windows.
import { test as base, expect } from "@playwright/test";
export { expect };
export const test = base.extend({
  context: async ({ context }, use) => {
    context.on("page", (page) => {
      void page.route(
        "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit",
        (route) =>
          route.fulfill({
            contentType: "text/javascript",
            body: `
          window.turnstile = {
            render(slot, options) {
              if (!options.sitekey || options.action !== "email_code") throw Error("Missing site key or action");
              queueMicrotask(() => options.callback("local-test"));
              return "test";
            },
            remove() {}
          };`,
          }),
      );
    });
    await use(context);
  },
});
