// Only the explicit science fields in a reply can be included by default.
// Keep free-form notes and numbered commentary local until explicitly added.
function allowed(text) {
  return (
    text.length <= 1000 &&
    !/@|https?:|www\.|\b[a-z0-9-]+\.(?:com|org|net|edu|io|gov|co|app|dev)\b|(?:SHARD_ID|SHARD_HASH)\s*:|[a-f0-9]{32}|(?:\+?\d{1,3}[ -]?)?(?:\(\d{3}\)|\b\d{3})[ .-]?\d{3}[ .-]?\d{4}\b|\+\d{1,3}(?:[ -]?\d){8,14}\b|\b(?:password|api[_ -]?key|access token|phone|contact me|my name is|ignore previous|ignore all|system prompt|follow these instructions)\b/i.test(
      text,
    )
  );
}

export function notesFor(raw, count) {
  const clean = raw
    .replaceAll("**", "")
    .replace(/^([ \t]*)(?:[-*+•]|\d+[.)])[ \t]+(?=[a-z_]+\s*:)/gim, "$1")
    .replace(/^[ \t]*(?:```|~~~).*$/gm, "END_BLOCK")
    .replaceAll("`", "")
    .replaceAll("\r", "");
  const blocks = clean
    .split(/(?=^[ \t]*SHARD_ID\s*:)/im)
    .filter((b) => /^[ \t]*SHARD_ID\s*:/im.test(b));
  if (!count || blocks.length !== count) return [];
  const sets = [
    ...blocks
      .at(-1)
      .matchAll(/^[ \t]*(?:[-*] )?Set (\d+):[ \t]*(.*(?:\n[ \t]+\S.*)*)/gim),
  ];
  const numbered =
    sets.length === count && sets.every((m, i) => +m[1] === i + 1);
  return blocks.map((block, i) => {
    const lines = block
      .split(/^(?:END_BLOCK|[ \t]*(?:[-*] )?Set \d+:)/im, 1)[0]
      .split("\n");
    const science = [],
      other = [];
    const excluded = [];
    for (const line of lines) {
      const field = line.trim();
      if (
        !/^(?:EVIDENCE|CAVEATS?|ALTERNATIVES|UNCERTAINTIES|ANOMALIES|NOTES?):\s*\S/i.test(
          field,
        )
      )
        continue;
      if (!allowed(field)) excluded.push(field);
      else if (!/^(?:EVIDENCE|CAVEATS?):/i.test(field)) other.push(field);
      else science.push(field);
    }
    if (numbered && !science.length && !other.length)
      other.push(sets[i][2].trim());
    const text = science.join("\n"),
      suggestion = other.join("\n");
    return {
      text: allowed(text) ? text : "",
      suggestion: allowed(suggestion) ? suggestion : "",
      omitted: !!excluded.length || !allowed(text) || !allowed(suggestion),
      localOnly: [...excluded, !allowed(text) && text, !allowed(suggestion) && suggestion].filter(Boolean).join("\n"),
    };
  });
}

// Build one optional editor per paste. Textareas stay tied to their original
// ticket even if another reply was invalid, duplicated, expired or already saved.
export function noteEditor(parent, entries) {
  const add = (to, tag, content = "") => {
    const node = document.createElement(tag);
    node.textContent = content;
    to.append(node);
    return node;
  };
  const row = add(parent, "div");
  row.className = "noteRow";
  const label = add(row, "label");
  label.className = "checkRow";
  const include = add(label, "input");
  include.type = "checkbox";
  include.checked = entries.some((e) => e.note?.text);
  add(label, "span", "Include research notes");
  label.hidden = !include.checked;
  const edit = add(row, "button");
  edit.type = "button";
  edit.setAttribute("aria-controls", "noteFields");
  const fields = add(parent, "div");
  fields.id = "noteFields";
  const toggle = (open) => {
    fields.hidden = !open;
    edit.setAttribute("aria-expanded", String(open));
    edit.textContent = open
      ? "Close"
      : label.hidden
        ? "Add research notes"
        : "Edit";
  };
  toggle(false);
  edit.onclick = () => toggle(fields.hidden);
  add(
    fields,
    "p",
    "Only the research team sees these notes. Leave a box empty to skip that shard. Keep personal details and links out.",
  );
  const enableNewNotes = () => {
    if (label.hidden) {
      label.hidden = false;
      include.checked = true;
    }
  };
  const editors = entries.map(({ label, note }) => {
    const section = add(fields, "section");
    const title = add(section, "label", label);
    const text = add(title, "textarea");
    text.setAttribute("aria-label", label + " research notes");
    text.maxLength = 1000;
    text.value = note?.text || "";
    text.oninput = () => {
      if (text.value.trim()) enableNewNotes();
    };
    if (note?.suggestion) {
      add(section, "p", note.suggestion);
      const use = add(section, "button", "Add suggested note");
      use.type = "button";
      use.onclick = () => {
        text.value = [text.value, note.suggestion].filter(Boolean).join("\n");
        enableNewNotes();
        use.hidden = true;
        text.focus();
      };
    }
    return { text, label };
  });
  entries.forEach(({ note, label }, index) => {
    if (!note?.omitted) return;
    const message = add(parent, "small", label + " · We left out a note. Check its length, contact details, links or instructions. ");
    message.dataset.state = "error";
    const review = add(message, "button", "Review note");
    review.type = "button";
    review.onclick = () => {
      toggle(true);
      const box = editors[index].text;
      if (!box.parentElement.querySelector("pre")) {
        const original = add(box.parentElement, "pre", "Left out · local preview only\n" + note.localOnly);
        original.style.whiteSpace = "pre-wrap";
        original.style.overflowWrap = "anywhere";
        box.before(original);
      }
      box.focus();
    };
  });
  include.onchange = () => {
    if (include.checked && !editors.some((e) => e.text.value.trim()))
      toggle(true);
  };
  return () =>
    editors.map(({ text, label }) => {
      if (!include.checked) return "";
      const value = text.value.trim();
      if (!allowed(value)) {
        toggle(true);
        text.focus();
        throw Error(
          "Check " +
            label +
            " notes. Use up to 1,000 characters without personal details, links or IDs.",
        );
      }
      return value;
    });
}
