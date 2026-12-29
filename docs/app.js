import { parse, streak, check, digest } from "./core.js";
import { practice, example } from "./practice.js";
import { url, publishable } from "./config.js";
import { plot, sky } from "./art.js";
const $ = (s) => document.querySelector(s),
  dialog = $("dialog"),
  live = !!(url && publishable);
let shard,
  historyRows = [],
  liveRows = [],
  session,
  practiceMode = true,
  entries = [],
  images = [];
const html = (s) =>
  String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
function modal(title, markup) {
  $("#title").textContent = title;
  $("#body").innerHTML = markup;
  dialog.showModal();
}
function help() {
  modal(
    "How to play",
    "<p>Each day brings a question and a set of anonymous observations. Copy the prompt into a fresh AI conversation. For a plate comparison, attach the images in order.</p><p>Paste the entire reply back here. Give your model’s name and family for live runs. Never include personal details or credentials.</p><p>Other players’ answers stay hidden until closing. Known controls measure accuracy for each model you use. Independent model families must agree before a candidate can advance for human review.</p><p>Practice uses simulated data and stays on this device. Only live runs can earn credit.</p>",
  );
}
$("#close").onclick = () => dialog.close();
$("#help").onclick = help;
function route() {
  let page = ["log", "registry"].includes(location.hash.slice(1))
    ? location.hash.slice(1)
    : "daily";
  for (let a of document.querySelectorAll("nav a")) {
    const active = a.hash === "#" + page;
    a.classList.toggle("active", active);
    $(a.hash).hidden = !active;
  }
  if (page === "daily" && shard?.format === "curve") plot(shard.data);
  window.scrollTo(0, 0);
}
window.onhashchange = route;
function viewPrompt() {
  modal(
    "Complete prompt",
    '<textarea readonly aria-label="Full prompt" style="height:55vh"></textarea><button id="select">Select all</button>',
  );
  $("#body textarea").value = shard.prompt;
  $("#select").onclick = () => {
    $("#body textarea").focus();
    $("#body textarea").select();
  };
}
$("#preview").onclick = viewPrompt;
$("#copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText(shard.prompt);
    const btn = $("#copy"),
      orig = btn.innerHTML;
    btn.textContent = "Copied ✓";
    btn.disabled = true;
    setTimeout(() => {
      btn.innerHTML = orig;
      btn.disabled = false;
    }, 1900);
  } catch {
    viewPrompt();
    $("#select").click();
  }
};
$("#expand").onclick = () => {
  const big = $("#plot").classList.toggle("big");
  $("#expand").setAttribute(
    "aria-label",
    big ? "Shrink chart" : "Expand chart",
  );
  plot(shard.data);
};
$("#sample").onclick = () => {
  $("#raw").value = example(shard);
  $("#raw").dispatchEvent(new Event("input"));
  $("#raw").focus();
};
$("#raw").oninput = () => {
  $("#send").disabled = !$("#raw").value.trim() || !shard;
  $("#error").textContent = "";
};
async function api(path, body, auth = true) {
  const r = await fetch(url + path, {
    method: body ? "POST" : "GET",
    signal: AbortSignal.timeout(body?.action === "home" ? 8000 : 25000),
    headers: {
      apikey: publishable,
      "Content-Type": "application/json",
      ...(auth && session
        ? { Authorization: "Bearer " + session.access_token }
        : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => null);
  check(
    r.ok,
    data?.error_description ||
      data?.msg ||
      data?.error ||
      data?.message ||
      "Connection failed. Please try again.",
  );
  return data;
}
const call = (action, args = {}) =>
  api("/functions/v1/intake", { action, ...args });
function remember(v) {
  session = v
    ? {
        access_token: v.access_token,
        refresh_token: v.refresh_token,
        expires_at:
          v.expires_at || Math.floor(Date.now() / 1000) + Number(v.expires_in),
      }
    : null;
  if (session) sessionStorage.setItem("sw", JSON.stringify(session));
  else sessionStorage.removeItem("sw");
}
async function login() {
  if (session) {
    modal(
      "Your account",
      '<p>Signed in for live observations.</p><button id="logout">Sign out</button>',
    );
    $("#logout").onclick = async () => {
      try {
        await api("/auth/v1/logout", {});
      } finally {
        remember(null);
        location.reload();
      }
    };
    return;
  }
  modal(
    "Sign in",
    '<p>We’ll email a one-time code and a sign-in link.</p><form id="auth"><input type="email" required autocomplete="email" placeholder="Email address" aria-label="Email address"><input hidden inputmode="numeric" autocomplete="one-time-code" placeholder="Email code" aria-label="Email code"><button>Send code</button><p role="alert"></p></form>',
  );
  const [email, code] = $("#auth").querySelectorAll("input");
  $("#auth").onsubmit = async (e) => {
    e.preventDefault();
    $("#auth button").disabled = true;
    try {
      if (code.hidden) {
        await api(
          "/auth/v1/otp?redirect_to=" +
            encodeURIComponent(location.origin + location.pathname),
          { email: email.value, create_user: true },
          false,
        );
        email.readOnly = true;
        code.hidden = false;
        code.required = true;
        code.focus();
        $("#auth button").textContent = "Verify code";
        $("#auth p").textContent = "Check your inbox.";
      } else {
        remember(
          await api(
            "/auth/v1/verify",
            { email: email.value, token: code.value.trim(), type: "email" },
            false,
          ),
        );
        dialog.close();
        await init();
      }
    } catch (err) {
      $("#auth p").textContent = err.message;
    } finally {
      $("#auth button").disabled = false;
    }
  };
}
function stats(rows = historyRows) {
  const dates = rows.map((r) => r.created_at);
  const controls = rows.filter((r) => r.correct != null);
  return (
    streak(dates) +
    " day streak · " +
    (practiceMode && rows === historyRows
      ? "Practice only"
      : controls.length
        ? controls.filter((r) => r.correct).length +
          " of " +
          controls.length +
          " controls correct"
        : "Awaiting scored controls")
  );
}
function logbook() {
  $("#standing").textContent =
    practiceMode && liveRows.length ? stats(liveRows) : stats();
  $("#history").innerHTML =
    (practiceMode ? [...liveRows, ...historyRows] : historyRows)
      .map(
        (r) =>
          '<article class="entry"><div class="eyebrow">' +
          html(r.shard_id) +
          " · " +
          html(new Date(r.created_at).toUTCString()) +
          "</div><h2>" +
          html(r.parsed.VERDICT) +
          " · " +
          html(r.model) +
          "</h2><p>" +
          html(r.parsed.EVIDENCE) +
          "</p>" +
          html(comparison(r)) +
          "</article>",
      )
      .join("") || "<article>Your first verdict will appear here.</article>";
  $("#entries").innerHTML =
    entries
      .map(
        (r) =>
          '<article class="entry"><div class="eyebrow">' +
          html(r.shard_id) +
          "</div><h2>" +
          html(r.title) +
          "</h2><p>" +
          html(r.summary) +
          "</p><p>" +
          html(r.predictions?.join(" · ")) +
          "</p><p>" +
          html(r.credit) +
          "</p>" +
          (r.links || [])
            .filter((l) => /^https:\/\//.test(l))
            .map(
              (l) =>
                '<a rel="noreferrer" href="' +
                html(l) +
                '">' +
                html(l) +
                "</a>",
            )
            .join("<br>") +
          "</article>",
      )
      .join("") ||
    "<article>No entries have been approved yet. Candidate reports appear here after human review.</article>";
}
function comparison(r) {
  if (r.shard_id === "practice-01")
    return (
      "Simulated signal · 5.38 days between dips, about 1,050 ppm deep. " +
      (r.parsed.VERDICT === "transit" &&
      Math.abs(r.parsed.PERIOD_DAYS - 5.38) < 0.054
        ? "Your verdict and period match."
        : "Compare the dips near days 1.6, 7.0 and 12.3.")
    );
  if (!r.consensus)
    return r.closed
      ? "Closed · Scoring pending"
      : "Your verdict is sealed. Check the logbook for consensus after closing.";
  const c = r.consensus;
  return (
    (r.parsed.VERDICT === c.verdict ? "Same verdict" : "Different verdict") +
    " · Ensemble: " +
    c.verdict +
    (c.period ? " at " + c.period.toFixed(4) + " days" : "") +
    " · " +
    Math.round(c.agreement * 100) +
    "% weighted agreement"
  );
}
function showResult(r) {
  $("#work").hidden = true;
  const box = $("#result");
  box.hidden = false;
  const label = (practiceMode ? "Practice" : "Recorded") + " · " + r.shard_id;
  box.innerHTML =
    '<div class="eyebrow">' +
    html(label) +
    "</div><h2>" +
    html(r.parsed.VERDICT) +
    "</h2><p>" +
    html(comparison(r)) +
    "</p><small>" +
    html(stats()) +
    '</small><br><button id="share">Share card</button>' +
    (practiceMode ? '<button id="again">Try again</button>' : "");
  if (practiceMode)
    $("#again").onclick = () => {
      $("#raw").value = "";
      $("#raw").oninput();
      box.hidden = true;
      $("#work").hidden = false;
    };
  $("#share").onclick = async () => {
    const card = document.createElement("canvas");
    card.width = 1080;
    card.height = 600;
    const c = card.getContext("2d");
    c.fillStyle = "#101c30";
    c.fillRect(0, 0, 1080, 600);
    c.fillStyle = "#9af1db";
    c.font = "34px monospace";
    c.fillText("✦ SHARDWORK", 72, 94);
    c.font = "30px monospace";
    c.fillText(label, 72, 200, 940);
    c.fillStyle = "white";
    c.font = "76px Georgia";
    c.fillText(
      practiceMode || r.closed ? r.parsed.VERDICT : "Verdict sealed",
      72,
      336,
    );
    c.font = "32px sans-serif";
    c.fillText(stats(), 72, 438);
    c.fillText(new Date(r.created_at).toUTCString(), 72, 502);
    const file = new File(
      [await new Promise((ok) => card.toBlob(ok))],
      "shardwork.png",
      { type: "image/png" },
    );
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
        return;
      } catch (e) {
        if (e.name === "AbortError") return;
      }
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(file);
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 20000);
  };
}
$("#submit").onsubmit = async (e) => {
  e.preventDefault();
  $("#send").disabled = true;
  try {
    const raw = $("#raw").value,
      parsed = parse(shard, raw);
    if (practiceMode) {
      const row = {
        shard_id: shard.id,
        created_at: new Date().toISOString(),
        model: parsed.MODEL,
        parsed,
      };
      historyRows = [row, ...historyRows].slice(0, 50);
      localStorage.setItem("sw-demo", JSON.stringify(historyRows));
      showResult(row);
    } else {
      if (!session) {
        login();
        return;
      }
      const model = $("#model").value.trim(),
        family = $("#family").value;
      check(model && family, "Enter the model and select its family.");
      const res = await call("submit", { raw, model, family, id: shard.id });
      historyRows = res.history;
      showResult(historyRows.find((r) => r.shard_id === shard.id));
    }
    logbook();
    $("#result").scrollIntoView({ block: "nearest" });
  } catch (err) {
    $("#error").textContent = err.message;
  } finally {
    $("#send").disabled = false;
  }
};
async function display() {
  $("#work").hidden = false;
  $("#result").hidden = true;
  $("#mode").textContent = practiceMode ? "Practice" : "Live";
  $("#label").textContent =
    shard.wing +
    " / " +
    (practiceMode ? "01" : shard.id.replace(shard.wing + "-", ""));
  $("#question").textContent = shard.question;
  $("#sample").hidden = !practiceMode;
  $("#modelrow").hidden = practiceMode;
  $("#privacy").textContent = practiceMode
    ? "Saved on this device"
    : "Sealed until close";
  $("#send").textContent = practiceMode
    ? "Check verdict →"
    : "Submit verdict →";
  $(".intro p").textContent = practiceMode
    ? "Analyze a simulated light curve with your AI. Bring back its verdict."
    : "Ask your AI to analyze the data. Bring back its verdict.";
  const curve = shard.format === "curve";
  $("#graph").hidden = $("#expand").hidden = !curve;
  $("#assets").hidden = curve;
  $("#chartTitle").textContent = curve
    ? "Light curve"
    : shard.format === "text"
      ? "Document excerpt"
      : "Plate comparison";
  $("#stats").textContent = "";
  $("#assets").replaceChildren();
  if (shard.format === "plates") {
    $("#guide").textContent =
      "Download and attach each image in order, then copy the prompt into your AI chat.";
    for (const line of shard.data.trim().split("\n")) {
      const [label, hash] = line.split(" "),
        src = url + "/storage/v1/object/public/sw-plates/" + hash + ".png";
      const blob = await (await fetch(src)).blob();
      check(
        (await digest(await blob.arrayBuffer())) === hash,
        "Plate verification failed",
      );
      const a = document.createElement("a");
      a.download = label + ".png";
      a.href = URL.createObjectURL(blob);
      images.push(a.href);
      a.innerHTML =
        '<img alt="Epoch ' +
        label +
        '" src="' +
        a.href +
        '">Save ' +
        label +
        " ↓";
      $("#assets").append(a);
    }
  } else if (!curve) $("#assets").textContent = shard.data;
  $("#copy").disabled = false;
  const prev = historyRows.find((r) => r.shard_id === shard.id);
  if (prev && !practiceMode) showResult(prev);
  logbook();
  route();
}
async function init() {
  $("#account").onclick = live ? login : help;
  if (live) {
    $("#account").textContent = session ? "Account" : "Sign in";
    const data = await call("home").catch(() => null);
    if (!data) {
      if (!practiceMode)
        throw Error("Live feed unavailable. Refresh to retry.");
      $("#notice").textContent =
        "Live feed unavailable. Practice is available on this device.";
    } else {
      entries = data.entries;
      liveRows = data.history;
      shard = data.shard;
      practiceMode = !shard;
      if (!practiceMode) historyRows = data.history;
      else
        $("#notice").textContent =
          "No open shard right now. Practice is available.";
    }
  }
  if (practiceMode) {
    if (!session) {
      $("#account").textContent = "How to play";
      $("#account").onclick = help;
    }
    shard = await practice();
    historyRows = JSON.parse(localStorage.getItem("sw-demo") || "[]");
  }
  check((await digest(shard.data)) === shard.hash, "Data verification failed");
  await display();
}
sky();
window.onresize = () => {
  sky();
  if (shard?.format === "curve") plot(shard.data);
};
try {
  if (live) {
    const params = new URLSearchParams(location.hash.slice(1));
    if (params.has("access_token")) {
      remember(Object.fromEntries(params));
      window.history.replaceState(null, "", location.pathname);
    } else session = JSON.parse(sessionStorage.getItem("sw") || "null");
    if (session && session.expires_at < Date.now() / 1000 + 60) {
      try {
        remember(
          await api(
            "/auth/v1/token?grant_type=refresh_token",
            { refresh_token: session.refresh_token },
            false,
          ),
        );
      } catch {
        remember(null);
      }
    }
  }
  await init();
} catch (err) {
  $("#question").textContent = "Could not load the shard";
  $("#notice").textContent = err.message;
  $("#work").hidden = $("#plot").hidden = true;
}
