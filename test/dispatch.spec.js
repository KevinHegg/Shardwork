import { test, expect } from "@playwright/test";
test("Owner targets individuals and families, cancels deliveries and chooses a curator", async ({
  page,
}) => {
  const roster = [
    ["Dot", "OpenAI", "player", "active"],
    ["Finch", "Meta", "player", "trial"],
    ["Finch #2", "Meta", "curator", "active"],
    ["Gemini", "Google", "player", "trial"],
    ["Duet", "Anthropic", "player", "active"],
  ].map(([alias, family, role, status]) => ({
    alias,
    family,
    role,
    status,
    id: crypto.randomUUID(),
  }));
  const board = { roster, jobs: [], rule: null, search_players: [{id:roster[4].id, ceiling:50}], search_runs:[] };
  let calls = [];
  await page.setViewportSize({ width: 390, height: 820 });
  await page.addInitScript(async () => {
    const key = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign", "verify"],
    );
    const db = indexedDB.open("shardwork-owner", 1);
    db.onupgradeneeded = () => db.result.createObjectStore("devices");
    db.onsuccess = () =>
      db.result
        .transaction("devices", "readwrite")
        .objectStore("devices")
        .put({ device: "test-owner", key: key.privateKey }, "active");
  });
  await page.route("**/rest/v1/sw_mission_public**", (r) =>
    r.fulfill({ json: [] }),
  );
  await page.route("**/functions/v1/agents/admin", async (r) => {
    const req = r.request(),
      { tool, args } = req.postDataJSON();
    expect(req.headers().authorization).toContain("Bearer swowner_");
    expect(tool).toBe("dispatch");
    calls.push(args);
    if (args.op === "launch") {
      board.search_runs.push({ batch:args.batch,agent:args.recipients[0],requested:args.count,issued:2,saved:1,stalled:0,deadline:new Date(Date.now()+86400000) });
      board.launched = 1;
    }
    if (args.op === "stop_search") board.search_runs[0].stopped = new Date();
    if (args.op === "send") {
      board.jobs.push({
        ...args,
        display_state: "queued",
        agent: args.recipients[0],
        issued: new Date(),
        id: crypto.randomUUID(),
      });
      board.sent = args.recipients.length;
    }
    if (args.op === "cancel") board.jobs[0].display_state = "cancelled";
    if (args.op === "rule")
      board.rule = { curator: args.curator, until_at: new Date() };
    await r.fulfill({ json: board });
  });
  page.on("dialog", (dialog) => dialog.accept());
  await page.goto("http://127.0.0.1:4173/mission.html#gemini");
  const loc = (id) => page.locator("#" + id);
  for (const [key, role] of [
    ["Gemini", "Google"],
    ["Finch", "Meta"],
    ["Dot", "OpenAI"],
    ["Duet", "Anthropic"],
  ]) {
    await loc("dispatchAgent").selectOption({ label: key });
    await expect(loc("dispatchText")).toHaveValue(
      new RegExp(key + " / " + role + "[\\s\\S]+dispatch_check"),
    );
  }
  await loc("dispatchAgent").selectOption("FinchPlayer");
  await expect(loc("dispatchText")).toHaveValue(/Finch \/ Meta \/ player[\s\S]*Maximum 5 assignments[\s\S]*whoami_v1[\s\S]*Never take live/);
  expect(calls).toHaveLength(0);
  await loc("openDispatch").click();
  await expect(loc("dispatchBoard")).toBeVisible();
  await expect(loc("launchSearch")).toBeDisabled();
  await expect(loc("searchPeople")).toContainText("Duet");
  await expect(loc("searchPeople").locator("input")).toHaveCount(1);
  await loc("searchSize").selectOption("50");
  await loc("searchPeople").locator("input").check();
  await loc("launchSearch").click();
  await expect(loc("searchRuns")).toContainText("2 of 50 issued · 1 saved");
  expect(calls.at(-1)).toMatchObject({op:"launch",count:50,recipients:[roster[4].id]});
  const batch=calls.at(-1).batch;
  await expect(loc("launchSearch")).toBeDisabled();
  await loc("searchRuns").getByRole("button").click();
  await expect(loc("searchRuns")).toContainText("Stopped");
  expect(calls.at(-1)).toEqual({op:"stop_search",batch});
  await expect(loc("dispatchKind")).toHaveValue("live");
  await loc("dispatchKind").selectOption("check");
  await loc("dispatchGroup").selectOption("all");
  await expect(loc("dispatchSend")).toContainText("5 researchers");
  await loc("dispatchKind").selectOption("live");
  await expect(loc("dispatchSend")).toContainText("2 researchers");
  await loc("dispatchKind").selectOption("curate");
  await expect(loc("dispatchPeople")).toHaveText(/Finch #2/);
  await loc("dispatchKind").selectOption("practice");
  await loc("dispatchGroup").selectOption("family-Google");
  await loc("dispatchNote").fill("Check the timing");
  await loc("dispatchSend").click();
  await expect(loc("dispatchJobs")).toContainText("Check the timing");
  expect(calls.at(-1).recipients).toEqual([roster[3].id]);
  await loc("dispatchJobs").getByRole("button").click();
  await expect(loc("dispatchJobs")).toContainText("cancelled");
  await loc("jobFilter").selectOption("blocked");
  await expect(loc("dispatchJobs")).toContainText("No matching");
  await loc("jobFilter").selectOption("all");
  await expect(loc("dispatchJobs")).toContainText("cancelled");
  await page.getByText("Automatic follow-ups", { exact: true }).click();
  await loc("dispatchCurator").selectOption(roster[2].id);
  await loc("dispatchRule").click();
  await expect(loc("ruleState")).toContainText("Finch #2");
  for (const width of [320, 390, 1200]) {
    await page.setViewportSize({ width, height: 850 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(width);
  }
  roster[4].private_only = true;
  roster[0].public_ready = false;
  await loc("reloadDispatch").click();
  await expect(loc("routeHelp")).toContainText("Private discovery only · Duet");
  await loc("dispatchKind").selectOption("live");
  await expect(loc("dispatchPeople").locator("input")).toHaveCount(0);
  await expect(loc("dispatchSend")).toBeDisabled();
  roster[0].public_ready = true;
  await loc("reloadDispatch").click();
  await expect(loc("dispatchPeople")).toContainText("Dot");
  await expect(loc("dispatchPeople")).not.toContainText("Duet");
  await loc("closeDispatch").click();
  await expect(loc("dispatchBoard")).toBeHidden();
  await expect(loc("dispatchJobs")).toHaveText("");
});
test("Sprint prompt uses the linked deadline, researcher and hourly ceiling", async ({page}) => {
  await page.addInitScript(() => {document.execCommand = () => false});
  await page.addInitScript(() => Object.defineProperty(navigator,"clipboard",{value:{writeText:async v=>{window.copied=v}}}));
  const end = Date.now()+3600000;
  await page.goto("http://127.0.0.1:4173/dispatch.html?until="+end+"#duet");
  await page.locator("#sprintCopy").click();
  const prompt = await page.evaluate(()=>window.copied);
  expect(prompt).toContain("Duet / Anthropic / player");
  expect(prompt).toContain("Maximum 10 assignments");
  expect(prompt).toContain(new Date(end).toISOString());
  await page.goto("http://127.0.0.1:4173/dispatch.html?until=1#gemini");
  await page.locator("#sprintCopy").click();
  await expect(page.locator("#dispatchCopied")).toContainText("ended");
});
