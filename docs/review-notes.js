// Suggest only explicit science fields and unambiguous, numbered set notes.
// Never post chat transcripts or automatically map shared prose by position.
export function notesFor(raw, count) {
  const clean = raw
    .replaceAll("**", "")
    .replaceAll("`", "")
    .replaceAll("\r", "");
  const blocks = clean
    .split(/(?=^[ \t]*SHARD_ID\s*:)/im)
    .filter((b) => /^[ \t]*SHARD_ID\s*:/im.test(b));
  if (!count || blocks.length !== count) return [];
  const fields = blocks.map((b) =>
    b
      .split("\n")
      .filter((l) =>
        /^\s*(?:EVIDENCE|CAVEATS?|ALTERNATIVES|UNCERTAINTIES|ANOMALIES|NOTES?):\s*\S/i.test(
          l,
        ),
      )
      .map((l) => l.trim())
      .join("\n"),
  );
  const tail = clean.slice(clean.toUpperCase().lastIndexOf("SHARD_ID"));
  const sets = [
    ...tail.matchAll(
      /^[ \t]*(?:[-*] )?Set (\d+):[ \t]*(.*(?:\n[ \t]+\S.*)*)/gim,
    ),
  ];
  if (sets.length === count && sets.every((m, i) => +m[1] === i + 1))
    sets.forEach((m, i) => {
      fields[i] ||= m[2].trim();
    });
  return fields;
}
export function reviewBox(parent, label, suggested, summary) {
  const box = document.createElement("section");
  function add(tag, text, to = box) {
    const el = document.createElement(tag);
    el.textContent = text;
    to.append(el);
    return el;
  }
  if (summary) {
    add("strong", label + " · " + summary.title);
    for (const line of summary.details)
      add("p", Array.isArray(line) ? line.join(" — ") : line);
  }
  const details = add("details", "");
  add(
    "summary",
    suggested ? "Review suggested notes" : "Add research notes (optional)",
    details,
  );
  details.open = !!suggested;
  add(
    "p",
    "Only include measurements and uncertainties. Remove personal details, links and instructions. Notes are private to the research team.",
    details,
  );
  const text = add("textarea", "", details);
  text.setAttribute("aria-label", label + " research notes");
  text.maxLength = 1000;
  text.value = suggested || "";
  const prompt = add("label", " Include these notes with " + label, details);
  const agree = document.createElement("input");
  agree.type = "checkbox";
  prompt.prepend(agree);
  text.oninput = () => {
    agree.checked = false;
  };
  parent.append(box);
  return () => {
    if (!agree.checked) return "";
    const note = text.value.trim();
    if (
      !note ||
      note.length > 1000 ||
      /@|https?:|www\.|(?:SHARD_ID|SHARD_HASH):|[a-f0-9]{32}/i.test(note)
    ) {
      details.open = true;
      text.focus();
      throw Error(
        "Check " +
          label +
          " notes. Use 1–1,000 characters without contact details, links or IDs.",
      );
    }
    return note;
  };
}
