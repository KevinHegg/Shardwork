import { prepare, check } from "./core.js";
import { url } from "./config.js?v=beta1";
import { practice } from "./practice.js";
export const assetURL = (hash) =>
  url + "/storage/v1/object/public/sw-plates/" + hash + ".png";
export function plateLinks(s) {
  if (s.format !== "plates" || s.attachments) return s;
  const links = s.data
    .trim()
    .split("\n")
    .map((line) => {
      const [label, hash] = line.split(" ");
      return label + " " + assetURL(hash);
    });
  return {
    ...s,
    prompt: s.prompt
      .replace(
        "Use the attached images in letter order.",
        "Use the attached images in letter order, or fetch ONLY the PNG files listed below. If you cannot view them, ask for the attachments before answering.",
      )
      .replace("No web search", links.join("\n") + "\n\nNo web search"),
  };
}
export async function loadPractice() {
  const rows = await (await fetch("./beta.json")).json();
  const shards = await Promise.all(
    rows.map(async (row) => {
      const s = await prepare(row);
      check(s.hash === row.hash, "Check data for " + row.id);
      return plateLinks(s);
    }),
  );
  return [...shards, await practice()];
}
export function shortId(s) {
  return s.id === "practice-01"
    ? "Demo"
    : s.id.replace(s.wing + "-", "").toUpperCase();
}
export function describe(s) {
  if (s.id === "practice-01") return "Demo · Simulated curve";
  const rows = s.data.trim().split("\n");
  return (
    shortId(s) +
    " · " +
    (s.format === "plates"
      ? rows.length + " sky images"
      : Number(rows.at(-1).split(",")[0]).toFixed(1) + " days")
  );
}
const format = (v, suffix = "") => (v == null ? "—" : v + suffix);
export function comparisonTable(rows, escape) {
  if (!rows.length) return "";
  const photo = "RANKING" in rows[0].parsed;
  const headings = [
    "Model",
    "Verdict",
    ...(photo ? ["Ranking", "Change"] : ["Period", "Depth", "Duration"]),
    "Confidence",
  ];
  const lines = rows.map(({ model, parsed: p }) => [
    model,
    p.VERDICT,
    ...(photo
      ? [p.RANKING, format(p.CHANGE_MAGNITUDES, " mag")]
      : [
          format(p.PERIOD_DAYS, " d"),
          format(p.DEPTH_PPM, " ppm"),
          format(p.DURATION_HOURS, " h"),
        ]),
    p.CONFIDENCE + "%",
  ]);
  return (
    '<div class="compare"><div class="row"><h3>' +
    rows.length +
    " practice " +
    (rows.length === 1 ? "run" : "runs") +
    ' on this shard</h3></div><div tabindex="0" class="scroller"><table><thead><tr>' +
    headings.map((h) => "<th>" + h + "</th>").join("") +
    "</tr></thead><tbody>" +
    lines
      .map(
        (line) =>
          "<tr>" +
          line.map((v) => "<td>" + escape(v) + "</td>").join("") +
          "</tr>",
      )
      .join("") +
    "</tbody></table></div><small>Newest first · Confidence is self-reported by each AI.</small></div>"
  );
}
