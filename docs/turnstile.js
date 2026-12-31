// Only the public site key belongs here. The verification secret stays in Auth.
const sitekey = "0x4AAAAAAHLZG90v0be9CKTf";
let loading;
function load() {
  if (window.turnstile) return Promise.resolve();
  if (!loading)
    loading = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      const timer = setTimeout(() => {
        script.remove();
        reject(Error("Verification timed out. Try again."));
      }, 20000);
      script.src =
        "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.onload = () => {
        clearTimeout(timer);
        resolve();
      };
      script.onerror = () => {
        clearTimeout(timer);
        script.remove();
        reject(Error("Could not load verification. Try again."));
      };
      document.head.append(script);
    }).catch((e) => {
      loading = undefined;
      throw e;
    });
  return loading;
}
export async function captcha(form) {
  if (!sitekey) return {};
  const open = () => form.isConnected && !form.closest("dialog:not([open])");
  await load();
  if (!open()) throw Error("Sign-in closed");
  const slot = document.createElement("div");
  form.append(slot);
  let id, timer;
  try {
    const token = await new Promise((resolve, reject) => {
      const fail = () => {
        reject(Error("Verification failed or expired. Try again."));
        return true;
      };
      timer = setTimeout(fail, 120000);
      id = window.turnstile.render(slot, {
        sitekey,
        size: slot.clientWidth < 300 ? "compact" : "flexible",
        retry: "never",
        "response-field": false,
        action: "email_code",
        callback: resolve,
        "error-callback": fail,
        "expired-callback": fail,
        "timeout-callback": fail,
      });
    });
    if (!open()) throw Error("Sign-in closed");
    if (typeof token !== "string" || !token.trim())
      throw Error("Verification incomplete. Try again.");
    return { gotrue_meta_security: { captcha_token: token } };
  } finally {
    clearTimeout(timer);
    if (id != null) window.turnstile.remove(id);
    slot.remove();
  }
}
