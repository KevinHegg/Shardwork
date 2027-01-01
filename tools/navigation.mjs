// Regenerate static navigation with node tools/navigation.mjs.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
const dir = new URL("../docs/", import.meta.url);
for (const page of readdirSync(dir).filter((n) => n.endsWith(".html"))) {
  const path = new URL(page, dir);
  const html = readFileSync(path, "utf8");
  if (!html.includes('class="siteHeader')) continue;
  const owner = ["dispatch.html", "agents.html"].includes(page);
  const home = page === "index.html" ? "#participate" : "./#participate";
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
    "</nav>\n      </div>\n    </header>";
  writeFileSync(
    path,
    html
      .replace(
        /(?:<a class="skip(?:Main)?"[^>]*>.*?<\/a>\s*)?<header class="siteHeader[^>]*>[\s\S]*?<\/header>/,
        header,
      )
      .replace(/<main(?! id="main")/, '<main id="main" tabindex="-1"')
      .replace("navigation.css?v=1", "navigation.css?v=2"),
  );
}
