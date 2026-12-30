// Keep copying inside the click's user gesture. Some remote browsers have
// separate system and web clipboards. Selection shares the manual Copy path.
export async function copyText(text) {
  const focused = document.activeElement;
  const box = document.createElement("textarea");
  box.readOnly = true;
  box.autocomplete = "off";
  box.style.cssText =
    "position:fixed;inset:0 auto auto 0;opacity:0;pointer-events:none;font-size:16px";
  box.value = text;
  document.body.append(box);
  try {
    box.focus({ preventScroll: true });
    box.select();
    box.setSelectionRange(0, text.length);
    if (document.execCommand?.("copy")) return;
  } catch {
    // Continue with the asynchronous Clipboard API when selection is blocked.
  } finally {
    box.value = "";
    box.remove();
    focused?.focus({ preventScroll: true });
  }
  await navigator.clipboard.writeText(text);
}
