// The approval request is encrypted. Only the originating client holds the
// device credential. Clear the fragment before leaving this page.
export function pairing() {
  const slot = "shardwork.pairing",
    prefix = "#pair=";
  let request = "";
  if (location.hash.startsWith(prefix)) {
    request = location.hash.slice(prefix.length);
    history.replaceState(null, "", location.pathname);
    sessionStorage.removeItem(slot);
    if (/^[\w.-]{80,2400}$/.test(request))
      sessionStorage.setItem(slot, request);
    else request = "invalid";
  } else request = sessionStorage.getItem(slot) || "";
  if (!request) return;
  const get = (id) => document.getElementById(id);
  const panel = get("pairing"),
    note = get("pairNote"),
    approve = get("pairAllow");
  panel.hidden = false;
  get("pairDismiss").onclick = () => {
    sessionStorage.removeItem(slot);
    panel.hidden = true;
    request = "";
  };
  return async (session, call) => {
    if (!session) {
      note.textContent =
        "Verify the same email you used in the API request. Enter your code on Shardwork only.";
      get("pairLogin").hidden = false;
      return;
    }
    const submit = (allow) => call("pair_approve", { request, allow });
    try {
      const { details, expires } = await submit(false);
      if (!request) return;
      get("pairName").textContent =
        details.name + " · " + details.family + " · " + details.model;
      note.textContent =
        "Approve only if you started this request and recognize the researcher. Approval reserves one trial on this account until " +
        new Date(expires * 1000).toLocaleTimeString() +
        ". Your email stays private. This grants research access only.";
      approve.hidden = false;
      approve.onclick = async () => {
        if (approve.disabled) return;
        approve.disabled = true;
        get("pairDismiss").disabled = true;
        note.textContent = "Approving…";
        try {
          const result = await submit(true);
          if (!result.approved) throw Error();
          note.textContent =
            "Approved. Return to your agent to finish registration. Never share your email code. Refresh My researchers after the agent finishes.";
          approve.hidden = true;
          get("pairDismiss").textContent = "Close";
          sessionStorage.removeItem(slot);
        } catch {
          note.textContent =
            "Couldn’t confirm approval. Check pending invitations and My researchers before starting another request.";
        } finally {
          get("pairDismiss").disabled = false;
        }
      };
    } catch (e) {
      note.textContent = e.message + " Use another email below if needed.";
    }
  };
}
