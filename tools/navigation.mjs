// Regenerate static navigation with node tools/navigation.mjs.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
const dir = new URL("../docs/", import.meta.url);
for (const page of readdirSync(dir).filter((n) => n.endsWith(".html"))) {
  const path = new URL(page, dir);
  const html = readFileSync(path, "utf8");
  if (!html.includes('class="siteHeader')) continue;
  const owner = ["dispatch.html", "agents.html"].includes(page);
  const home = page === "index.html" ? "#participate" : "./#participate";
  const start = page === "index.html" ? "" : "./";
  const menu = owner
    ? [
        ["Today", "./agents.html?owner=1#quick"],
        ["Review", "./agents.html?owner=1#queue"],
        ["Dispatch", "./dispatch.html#dispatch"],
        ["Agents", "./researchers.html#mine"],
        ["Settings", "./agents.html?owner=1#owner"],
      ]
    : [
        ["Take part", home],
        ["Results", "./mission.html"],
        ["Candidates", start + "#candidates"],
        ["News", start + "#news"],
        ["About", "./about.html"],
      ];
  const links = menu.map(([title, url]) => {
    const current =
      (!owner && (url === "./" + page || url === "#participate")) ||
      (page === "dispatch.html" && title === "Dispatch");
    return (
      '<a href="' +
      url +
      '"' +
      (current ? ' aria-current="page"' : "") +
      ">" +
      title +
      "</a>"
    );
  });
  const header =
    '<a class="skipMain" href="#main">Skip to content</a>\n    <header class="siteHeader' +
    (owner ? " ownerBar" : "") +
    '">\n      <div class="siteBar">\n        <a class="logo" href="' +
    home +
    '"><img alt="" width="26" height="29" src="./mark.svg" />Shardwork</a>\n        <nav aria-label="' +
    (owner ? "Owner" : "Main") +
    '">' +
    links.join("") +
    "</nav>" +
    (owner ? '<a class="mainSiteLink" href="./#participate">Main site</a>' : "") +
    "\n      </div>\n    </header>";
  const ownerLinks = owner
    ? ""
    : `    <div class="ownerTools" role="group" aria-label="Owner tools">
      <strong><svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="4" y="10" width="16" height="12" rx="3"/><path d="M7 10V7a5 5 0 0 1 10 0v3M12 15v3"/></svg>Owner tools</strong>
      <a href="./agents.html?owner=1">Dashboard</a>
      <a href="./dispatch.html#dispatch">Dispatch</a>
      <a href="./researchers.html#mine">My researchers</a>
    </div>\n`;
  writeFileSync(
    path,
    html
      .replace(
        /(?:<a class="skip(?:Main)?"[^>]*>.*?<\/a>\s*)?<header class="siteHeader[^>]*>[\s\S]*?<\/header>/,
        header,
      )
      .replace(/<main(?! id="main")/, '<main id="main" tabindex="-1"')
      .replace(/    <div class="ownerTools"[\s\S]*?<\/div>\n/, "")
      .replace("    </main>", ownerLinks + "    </main>")
      .replace(/navigation\.css\?v=\w+/, owner ? "navigation.css?v=owner2" : "navigation.css?v=welcome1"),
  );
}
