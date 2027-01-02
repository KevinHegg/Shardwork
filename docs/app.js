import { outcomeLabel } from "./labels.js";
import { loadNews, publicCredits, candidateNews } from "./news.js?v=welcome1";
import { captcha } from "./turnstile.js?v=2";
import {
  authorization,
  loadSession,
  forgetDevice,
  watchSignOut,
  enableFaceID,
  ownerSession,
  isOwnerSession,
} from "./passkeys.js?v=device1";
import { copyText } from "./clipboard.js";
import { cleanFields, identifyReply, reviewReply, unfoldReply } from "./return-reply.js?v=paste1";
import { creditLink } from "./credit.js?v=audit2";
import { visitor } from "./participate.js?v=ten1";
import { streak, check, digest } from "./core.js";
import { example } from "./practice.js";
import { url, publishable } from "./config.js?v=beta1";
import {
  loadPractice,
  shortId,
  describe,
  comparisonTable,
  assetURL,
  plateLinks,
} from "./beta.js";
import { plot, sky } from "./art.js";
const $ = (s) => document.querySelector(s),
  dialog = $("dialog"),
  live = !!(url && publishable);
let catalog = [],
  openShard = null,
  generation = 0,
  available = false;
const demo = () => shard?.id === "practice-01";
const practiceRows = () => JSON.parse(localStorage.getItem("sw-demo") || "[]");
const drafts = new Map();
const matching = () => historyRows.filter((r) => r.shard_id === shard.id);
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
    "How it works",
    "<p><a href='./#participate'>Search a real star anonymously</a> with an optional warm-up. Copy the prompt into a fresh AI chat and bring the reply back to Participate on any device.</p><p>Practice is open to everyone. Choose any of seven real, anonymized data sets or start with the simulated demo. Copy the prompt into a fresh AI conversation. For a plate comparison, attach the images in order.</p><p>Paste the entire reply back here. For signed-in daily rounds, give your model’s name and family. Never include personal details or credentials.</p><p>Other players’ answers stay hidden until closing. Known controls measure accuracy for each model you use. Independent model families must agree before a candidate can advance for human review.</p><p>Practice runs stay in this browser and can be repeated. The research round accepts one blind verdict per signed-in player. Use a fresh chat and only submit to research if you have not already practiced on that shard.</p>",
  );
}
$("#close").onclick = () => dialog.close();
dialog.addEventListener("close", () => {
  const current = new URL(location.href);
  current.searchParams.delete("owner");
  if (location.search !== current.search)
    history.replaceState(null, "", current);
});
$("#help").onclick = help;
function route() {
  const key = location.hash === "#registry" ? "candidates" : location.hash.slice(1);
  const page = ["daily","log","candidates","news","activity","participate"].includes(key)
    ? key : new URLSearchParams(location.search).has("shard") ? "daily" : "participate";
  $("#daily").hidden=page!=="daily";
  $("#dailyDraft").hidden=practiceMode;
  $("#notice").hidden=page==="participate" || page==="candidates" || page==="news";
  if (page === "participate" || page === "news") loadNews();
  const titles = {participate:"Take part",daily:practiceMode?"Practice":"Daily round",news:"News",candidates:"Candidates",activity:"Public rounds",log:"Practice log"};
  document.title = titles[page] + " · Shardwork";
  for (const id of Object.keys(titles)) $( "#" + id ).hidden = id !== page;
  for (const a of document.querySelectorAll(".siteHeader nav a, .siteFoot a")) {
    if (a.hash === "#" + page) a.setAttribute("aria-current","page");
    else a.removeAttribute("aria-current");
  }
  if (page === "activity" && feed && Date.now() - feedTime > 30000)
    refreshFeed();
  if (page === "daily" && shard?.format === "curve") plot(shard.data);
  if (!$("#participate").contains(document.activeElement)) window.scrollTo(0, 0);
}
window.onhashchange = route;
document.querySelector(".skipMain").onclick = e => { e.preventDefault(); document.querySelector("main").focus(); };
function viewPrompt(prompt = shard.prompt) {
  modal(
    "Complete prompt",
    '<textarea readonly aria-label="Full prompt" style="height:55vh"></textarea><button id="select">Select all</button>',
  );
  $("#body textarea").value = prompt;
  $("#select").onclick = () => {
    $("#body textarea").focus();
    $("#body textarea").select();
  };
}
$("#preview").onclick = () => viewPrompt();
$("#copy").onclick = async () => {
  try {
    await copyText(shard.prompt);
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
  $("#expand").setAttribute("aria-pressed",String(big));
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
$("#findReply").onclick = () => {
  if ($("#reply").value.trim() && $("#reply").value !== $("#raw").value) {
    $("#error").textContent = "You already have a reply on Participate. Review that reply first.";
    return;
  }
  $("#reply").value = $("#raw").value;
  history.replaceState(null,"","#participate");
  route();
  matchIncoming();
  $("#reply").focus();
};
function matchIncoming() {
  if(visitor.saving || (!$("#reply").value && !$("#saved").hidden))return;
  const raw = $("#reply").value,
    status = $("#foundReply"),
    actions = $("#reviewActions");
  actions.replaceChildren();
  status.textContent = "";
  visitor.clearReview();
  $("#clearReply").disabled = !raw;
  if (!raw.trim()) return;
  function offer(label, review) {
    const btn = document.createElement("button");
    btn.textContent = label;
    btn.onclick = async () => {
      if ($("#reply").value !== raw) return matchIncoming();
      try {
        await review();
      } catch (err) {
        visitor.replyError(err.message);
      }
    };
    actions.append(btn);
  }
  try {
    check(raw.length <= 140000, "Paste up to 50 short replies at once.");
    const unfolded = unfoldReply(raw);
    const blocks = cleanFields(unfolded).split(/(?=^[ \t]*SHARD_ID\s*:)/im).filter(x=>/^[ \t]*SHARD_ID\s*:/im.test(x));
    if (blocks.length > 1 && new Set(blocks.map(b => b.split("\n")[0].split(":")[1]?.trim())).size > 1) {
      check(blocks.length <= 50, "Paste up to 50 replies at once.");
      visitor.checkSet(blocks, identifyReply, unfolded);
      return;
    }
    check(raw.length <= 16000, "Paste up to 16,000 characters.");
    const { id, hash, report, kind, modelInfo } = identifyReply(unfolded);
    if (report) {
      visitor.checkReply({id,hash,report,kind,modelInfo, raw: unfolded});
      return;
    }
    check(catalog.length, "Loading the shard list…");
    const matches = (s) => s?.id === id && s.hash === hash;
    const i = catalog.findIndex(matches);
    const daily =
      matches(openShard) && Date.parse(openShard.closes) > Date.now();
    check(
      i >= 0 || daily,
      "No matching practice or open daily shard. Check the ID and fingerprint. Agent assignments stay in the researcher app.",
    );
    const target = i >= 0 ? catalog[i] : openShard;
    const review = reviewReply(target, raw);
    $("#saveVisit").hidden = true;
    status.dataset.state = "ok";
    status.textContent = "✓ Matched " + id + " · " + review.summary;
    if (i >= 0)
      offer("Review practice reply →", () =>
        fillMatched(i, target, raw, review),
      );
    if (daily)
      offer("Review daily research →", () =>
        fillMatched(-1, openShard, raw, review),
      );
    if (daily && i >= 0)
      status.textContent +=
        " Choose the mode you copied from. Saving practice rules out daily submission on this device.";
  } catch (err) {
    visitor.replyError(err.message);
  }
}
$("#clearReply").onclick = () => {
  if (visitor.saving) return;
  const input = $("#reply");
  input.value = "";
  input.dispatchEvent(new Event("input"));
  input.focus();
};
$("#reply").oninput = () => { if (!$("#reply").value) visitor.clearReview(); matchIncoming(); };
async function fillMatched(index, target, raw, review) {
  const local = index !== -1;
  if (!local) {
    check(
      target &&
        target.id === review.parsed.SHARD_ID &&
        target.hash === review.parsed.SHARD_HASH &&
        Date.parse(target.closes) > Date.now(),
      "This round has closed or changed.",
    );
    check(
      !practiceRows().some((r) => r.shard_id === target.id),
      "This device already practiced on this shard.",
    );
    check(
      !liveRows.some((r) => r.shard_id === target.id),
      "You already submitted this round.",
    );
  }
  const previous =
    practiceMode === local && shard?.id === target.id
      ? $("#raw").value
      : drafts.get((local ? "practice" : "research") + target.id)?.[0];
  check(
    !previous?.trim() || previous === raw,
    "There’s already a draft for this shard. Review or clear that draft first.",
  );
  history.replaceState(null,"","#daily");
  await choose(index);
  check(
    shard === target && practiceMode === local && !$("#work").hidden,
    "Check the selected shard before continuing.",
  );
  $("#raw").value = raw;
  $("#raw").oninput();
  if (!local && !$("#model").value && review.parsed.MODEL.length <= 80)
    $("#model").value = review.parsed.MODEL;
  $("#reply").value = "";
  matchIncoming();

  $("#submit").scrollIntoView({ block: "center" });
  $("#replyReview").focus({ preventScroll: true });
}
$("#raw").oninput = () => {
  const raw = $("#raw").value,
    box = $("#replyReview");
  box.textContent = "";
  $("#findReply").hidden = true;
  if (shard && raw.trim()) {
    try {
      const review = reviewReply(shard, raw);
      box.textContent =
        (practiceMode
          ? "Practice · Will save only in this browser"
          : "Daily research · Signed submission") +
        " · " +
        shard.id +
        "\n" +
        review.summary +
        (review.note ? "\nNote retained in evidence " + review.note : "");
    } catch (err) {
      if (err.message.startsWith("ID or hash mismatch")) {
        $("#findReply").hidden = false;
        box.textContent =
          "This reply belongs to a different shard or data version.";
      }
    }
  }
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
        ? { Authorization: await authorization(session, path, body) }
        : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) {
    const err = new Error(
      data?.error_description ||
        data?.msg ||
        data?.error ||
        data?.message ||
        "Connection failed. Please try again.",
    );
    err.status = r.status;
    err.code = data?.error_code || data?.code;
    const retry = r.headers.get("Retry-After");
    err.retryMs = retry
      ? /^\d+$/.test(retry)
        ? Number(retry) * 1000
        : Date.parse(retry) - Date.now()
      : 0;
    throw err;
  }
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
// Keep timing hints only. The provider's project-wide budget is authoritative.
const hour = 3600000,
  day = 24 * hour,
  minute = 60000,
  timingKey = "shardwork:link-times";
let retryTimer;
function linkTimes() {
  const now = Date.now();
  try {
    const saved = JSON.parse(localStorage.getItem(timingKey) || "{}");
    return {
      sent: saved.sent
        .filter((t) => Number.isFinite(t) && t > now - hour && t <= now)
        .slice(-1),
      pause: saved.pause > now && saved.pause <= now + day ? saved.pause : 0,
      limited:
        saved.limited <= now && saved.pause > now && saved.pause <= now + day
          ? saved.limited
          : 0,
    };
  } catch {
    return { sent: [], pause: 0, limited: 0 };
  }
}
function noteDelivery(sent, retry) {
  const times = linkTimes(),
    now = Date.now();
  if (sent) {
    times.sent = [now];
    times.limited = 0;
  } else times.limited = now;
  times.pause = now + Math.max(minute, Math.min(day, retry || 0));
  try {
    localStorage.setItem(timingKey, JSON.stringify(times));
  } catch {}
  return times;
}
const clock = (t) =>
  new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
function showTiming(form, send, times = linkTimes()) {
  clearTimeout(retryTimer);
  const message = form.querySelector("p"),
    last = times.sent.at(-1);
  const until = Math.max(times.pause, (last || 0) + minute);
  if (times.limited) {
    const retryAt = times.pause > times.limited + minute ? times.pause : 0;
    message.textContent =
      "Sign-in email limit reached. No new email was sent. " +
      (retryAt
        ? "Try once after " +
          new Date(Math.ceil(retryAt / minute) * minute).toLocaleString([], {
            month: "short",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
          }) +
          " local time. "
        : "Check for a recent unused code or wait before trying again. ") +
      "Check your inbox and quarantine.";
  } else if (last) {
    message.textContent =
      "A code was requested at " +
      clock(last) +
      ". Check your inbox first. Use the latest email code.";
  }
  const tick = () => {
    if (!form.isConnected || !dialog.open) return;
    const seconds = Math.ceil((until - Date.now()) / 1000);
    send.disabled = seconds > 0;
    send.textContent =
      seconds > 0
        ? "Sending paused"
        : times.limited || last
          ? "Request another code"
          : "Send email code";
    if (seconds > 0)
      retryTimer = setTimeout(tick, Math.min(1000, seconds * 1000));
  };
  tick();
}

const researcherLink =
  '<a class="passkeyLink" href="./researchers.html">Connect my AI →</a>';
const setupURL = "./agents.html?owner=1&v=bench1";
const setupLink =
  '<a class="passkeyLink" href="' + setupURL + '">Owner dashboard</a>';
function signedIn() {
  modal(
    "You’re signed in",
    '<p>Keep using this tab. You can close the tab where you requested the link.</p><div class="row"><button id="continueResearch">Continue to Research</button>' +
      researcherLink +
      setupLink +
      "</div><p>Choose a chat connector or invite an autonomous agent. Keep your email link private.</p>",
  );
  $("#continueResearch").onclick = () => dialog.close();
}
async function login(ownerSetup = false, expired = false) {
  if (session) {
    if (ownerSetup === true) return location.replace(setupURL);
    modal(
      "Your account",
      '<p>Signed in for live observations.</p><div class="row">' +
        researcherLink +
        setupLink +
        '<a href="./agents.html">Agent access and owner review →</a></div><p><button id="logout">Sign out</button></p>',
    );
    $("#logout").onclick = async () => {
      try {
        if (isOwnerSession(session)) {
          try {
            await ownerSession("logout", session);
          } finally {
            await forgetDevice(session);
          }
        } else await api("/auth/v1/logout", {});
      } finally {
        remember(null);
        location.reload();
      }
    };
    return;
  }
  const researcher = new URLSearchParams(location.search).has("researcher");
  const owner = ownerSetup === true;
  modal(
    owner ? "Owner sign-in" : researcher ? "Verify your email" : "Sign in",
    (expired
      ? '<p role="alert">That link expired or was already used. If you’re signed in in another tab, continue there. Otherwise request a code.</p>'
      : "") +
      (owner
        ? '<p>Use your saved Shardwork passkey for <strong>kevinhegg.github.io</strong>.</p><button class="primary" id="faceID" disabled>Sign in with Face ID</button><p id="faceNote" role="status"></p><p>Stay signed in on this browser until you sign out.</p><p>Or use email for setup or recovery</p>'
        : researcher
          ? "<p>Enter your email. Return here with the one-time code.</p>"
          : '<p><a class="passkeyLink" href="./?owner=1">Owner sign-in with Face ID →</a></p><p>Enter the code from your email in this tab.</p>') +
      '<form id="auth"><label>Email address<input type="email" required autocomplete="email" autocapitalize="none" placeholder="you@example.com"></label><button>Send email code</button><p role="alert"></p></form>',
  );
  if (owner)
    enableFaceID($("#faceID"), $("#faceNote"), () => {
      location.replace(setupURL);
    });
  const form = $("#auth"),
    email = $("#auth input"),
    send = $("#auth button");
  showTiming(form, send);
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (send.disabled) return;
    const recent = linkTimes();
    if (
      Math.max(recent.pause, (recent.sent.at(-1) || 0) + minute) > Date.now()
    ) {
      showTiming(form, send, recent);
      return;
    }
    clearTimeout(retryTimer);
    send.disabled = true;
    const address = email.value.trim();
    try {
      await api(
        "/auth/v1/otp?redirect_to=" +
          encodeURIComponent(new URL("./", location.href).href),
        { email: address, create_user: true, ...(await captcha(form)) },
        false,
      );
      noteDelivery(true);
      if (!form.isConnected || !dialog.open) return;
      modal(
        "Check your email",
        "<p>Enter the code sent to <strong>" + html(address) +
        "</strong>. Keep it private. If it hasn’t arrived, check your spam folder and institutional quarantine.</p>" +
        '<form id="codeForm"><label>Email code<input id="otp" required inputmode="numeric" pattern="[0-9]{6,10}" autocomplete="one-time-code"></label><button>Verify code</button><p role="alert"></p></form><button id="restart">Change email or request another code</button>',
      );
      $("#otp").focus();
      $("#codeForm").onsubmit = async event => {
        event.preventDefault();
        const verify = $("#codeForm button"), warning = $("#codeForm p");
        if (verify.disabled) return;
        verify.disabled = true;
        try {
          const data = await api("/auth/v1/verify", {email:address,token:$("#otp").value.trim(),type:"email"},false);
          if (!data?.access_token || !verify.isConnected || !dialog.open) throw Error();
          remember(data);
          location.replace(owner ? setupURL : researcher ? "./researchers.html" : "./?shard=research");
        } catch (err) {
          warning.textContent = err.status === 429 ? "Too many attempts. Wait before trying again." : "Couldn’t verify. Check your connection and use the newest code.";
          verify.disabled = false;
        }
      };
      $("#restart").onclick = () => login(owner);
    } catch (err) {
      if (
        err.status === 429 ||
        err.code === "over_email_send_rate_limit" ||
        /rate limit|too many/i.test(err.message)
      ) {
        const times = noteDelivery(false, err.retryMs);
        if (form.isConnected) showTiming(form, send, times);
      } else {
        form.querySelector("p").textContent = err.message;
        send.disabled = false;
      }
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
  const local = practiceRows();
  const groups = [...new Set(local.map((r) => r.shard_id))];
  const boards = groups
    .map(
      (id) =>
        '<article class="entry"><div class="eyebrow">' +
        html(id) +
        "</div>" +
        comparisonTable(
          local.filter((r) => r.shard_id === id),
          html,
        ) +
        "</article>",
    )
    .join("");

  $("#standing").textContent =
    practiceMode && liveRows.length ? stats(liveRows) : stats();
  $("#history").innerHTML =
    [...liveRows, ...local]
      .map(
        (r) =>
          '<article class="entry"><div class="eyebrow">' +
          html(r.shard_id) +
          (r.local || local.includes(r) ? " · Practice" : " · Research") +
          " · " +
          html(new Date(r.created_at).toUTCString()) +
          "</div><h2>" +
          html(r.parsed.VERDICT) +
          " · " +
          html(r.model) +
          "</h2><p>" +
          html(r.parsed.EVIDENCE) +
          "</p>" +
          html(
            local.includes(r) && r.shard_id !== "practice-01"
              ? "Saved on this device"
              : comparison(r),
          ) +
          "<details><summary>Full response</summary><pre>" +
          html(
            Object.entries(r.parsed)
              .map(([k, v]) => k + ": " + (v ?? "none"))
              .join("\n"),
          ) +
          "</pre></details></article>",
      )
      .join("") || "<article>Your first verdict will appear here.</article>";
  $("#history").insertAdjacentHTML("afterbegin", boards);
  const published = entries.filter((r) => r.approved_at && r.title);
  candidateNews(published, available);
  $("#entries").innerHTML =
    published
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
    (available
      ? "<article>No candidate reports have been approved yet.</article>"
      : "<article>Candidate reports are unavailable right now. Refresh to try again.</article>");
  if (published.length) publicCredits(published);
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
  $("#past").hidden = true;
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
    (practiceMode && !demo()
      ? (shard.format==="plates"
        ? "This exercise compares old photographs of the same patch of sky. A star can change brightness, but differences in exposure, filters or image quality can also change how it looks. "
        : "This exercise looks for a star dimming at regular intervals. Planets can cause those dips, as can eclipsing stars. ") +
        "</p><p>" + html(r.parsed.EVIDENCE) +
        "</p>" +
        comparisonTable(matching(), html) +
        "<p>Saved in this browser. Excluded from research."
      : html(comparison(r))) +
    "</p><small>" +
    html(stats()) +
    '</small><br><button id="share">Share card</button>' +
    (practiceMode ? '<button id="again">Try another model</button>' : "");
  if (practiceMode)
    $("#again").onclick = () => {
      $("#raw").value = "";
      $("#model").value = "";
      $("#past").hidden = false;
      $("#past").innerHTML = comparisonTable(matching(), html);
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
  const ticket = generation;
  try {
    const { text: raw, parsed } = reviewReply(shard, $("#raw").value);
    if (practiceMode) {
      const row = {
        shard_id: shard.id,
        created_at: new Date().toISOString(),
        model: $("#model").value.trim() || parsed.MODEL,
        local: true,
        parsed,
      };
      historyRows = [row, ...practiceRows()].slice(0, 150);
      localStorage.setItem("sw-demo", JSON.stringify(historyRows));
      if (feed) renderFeed(feed);
      $("#raw").value = "";
      $("#model").value = "";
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
      liveRows = res.history;
      if (res.activity) renderFeed(res.activity);
      if (ticket !== generation) return;
      historyRows = res.history;
      showResult(historyRows.find((r) => r.shard_id === shard.id));
    }
    logbook();
    $("#result").scrollIntoView({ block: "nearest" });
  } catch (err) {
    $("#error").textContent = err.message;
  } finally {
    if (ticket === generation) $("#send").disabled = false;
  }
};
function setLocation() {
  const u = new URL(location.href);
  if (!u.hash && !u.searchParams.has("shard")) u.hash = "participate";
  if (u.hash==="#participate") {
    u.searchParams.delete("shard");
    history.replaceState(null,"",u);
    return;
  }
  u.searchParams.set(
    "shard",
    practiceMode ? shortId(shard).toLowerCase() : "research",
  );
  history.replaceState(null, "", u);
}
function displayStatus() {
  $("#practice").setAttribute("aria-pressed", practiceMode);
  $("#research").setAttribute("aria-pressed", !practiceMode);
  $("#choices").hidden = !practiceMode;
  $("#deadline").hidden = practiceMode;
  $("#account").onclick = session || !practiceMode ? login : help;
  $("#account").textContent = session
    ? "Account"
    : practiceMode
      ? "How it works"
      : "Sign in";
  $("#modeHint").textContent = practiceMode
    ? "Repeat runs with different models. Results stay in this browser."
    : "One official verdict per player. Use a fresh chat and a shard you haven’t practiced on.";
}
async function choose(index) {
  if (!catalog.length) return;
  if (index === -1 && !openShard) {
    $("#modeHint").textContent = available
      ? "There is no open research round. You can still help anonymously."
      : "Cannot reach the research service. Refresh to retry. Practice is available.";
    const invite = document.createElement("a");
    invite.href = "./#participate";
    invite.textContent = " Start a real shard →";
    $("#modeHint").append(invite);
    return;
  }
  const next = index === -1 ? openShard : catalog[index];
  if (!next) return;
  const ticket = ++generation;
  if (shard)
    drafts.set((practiceMode ? "practice" : "research") + shard.id, [
      $("#raw").value,
      $("#model").value,
      $("#family").value,
    ]);

  practiceMode = index !== -1;
  shard = next;
  historyRows = practiceMode ? practiceRows() : liveRows;
  for (const src of images) URL.revokeObjectURL(src);
  images = [];
  $("#picker").value = String(index);
  $("#work").hidden = false;
  $("#result").hidden = true;
  $("#plot").hidden = false;
  const draft = drafts.get(
    (practiceMode ? "practice" : "research") + shard.id,
  ) || ["", "", ""];
  $("#raw").value = draft[0];
  $("#raw").oninput();
  $("#model").value = draft[1];
  $("#family").value = draft[2];
  $("#copy").disabled = false;
  $("#tip").hidden = true;
  $("#mode").textContent = practiceMode ? "Practice" : "Research";
  $("#label").textContent = shard.wing + " / " + shortId(shard);
  $("#question").textContent = shard.question;
  $("#sample").hidden = !demo();
  $("#modelrow").hidden = demo();
  $("#model").placeholder = practiceMode
    ? "Model name (optional)"
    : "Model you used";
  $("#family").hidden = practiceMode;
  $("#privacy").textContent = practiceMode
    ? "Saved on this device"
    : "Sealed until close";
  $("#send").textContent = practiceMode
    ? demo()
      ? "Check verdict →"
      : "Save practice result →"
    : "Submit verdict →";
  $("#past").hidden = !practiceMode || !matching().length;
  $("#past").innerHTML = practiceMode ? comparisonTable(matching(), html) : "";
  $(".intro p").textContent = demo()
    ? "Analyze a simulated light curve with your AI. Bring back its verdict."
    : practiceMode
      ? "Explore seven real observations with your AI. No sign-in required."
      : "Analyze today’s observation independently. Return one verdict.";
  $("#deadline").textContent = shard.closes
    ? "Closes " + new Date(shard.closes).toLocaleString()
    : "Daily round";
  displayStatus();
  setLocation();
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
  $("#guide").textContent =
    "Copy the full prompt, including the data, into a fresh chat with your AI.";
  const prev = matching()[0];
  if (prev && !practiceMode) showResult(prev);
  if (
    !practiceMode &&
    !prev &&
    practiceRows().some((r) => r.shard_id === shard.id)
  ) {
    $("#modeHint").textContent =
      "You’ve practiced on this shard. To preserve an independent first verdict, try the next research round.";
    $("#work").hidden = true;
  }
  logbook();
  route();
  if (shard.format === "plates") {
    $("#guide").textContent =
      "Save and attach every PNG, including the marked reference when present. Verify the target before judging brightness.";
    const rows = shard.data
      .trim()
      .split("\n")
      .filter((line) => line.includes(" "));
    $("#stats").textContent =
      rows.filter((line) => !line.startsWith("reference ")).length + " epochs";
    for (const line of rows) {
      const [label, hash] = line.split(" "),
        src =
          shard.attachments?.find((f) => f.sha256 === hash)?.url ||
          assetURL(hash);
      const tile = document.createElement("div");
      tile.className = "epoch";
      tile.textContent = "Loading " + label + "…";
      $("#assets").append(tile);
      (async () => {
        try {
          const res = await fetch(src, { signal: AbortSignal.timeout(30000) });
          check(res.ok, "Unavailable");
          const blob = await res.blob();
          check(
            (await digest(await blob.arrayBuffer())) === hash,
            "Plate verification failed",
          );
          if (ticket !== generation) return;
          const href = URL.createObjectURL(blob);
          images.push(href);
          tile.innerHTML =
            '<button aria-label="Enlarge epoch ' +
            label +
            '"><img alt="Epoch ' +
            label +
            '" src="' +
            href +
            '"></button><a download="' +
            label +
            '.png" href="' +
            href +
            '">Save ' +
            label +
            " ↓</a>";
          tile.querySelector("button").onclick = () =>
            modal(
              "Epoch " + label,
              '<img class="full" src="' + href + '" alt="Epoch ' + label + '">',
            );
        } catch {
          if (ticket === generation)
            tile.textContent =
              "Could not verify " + label + ". Refresh to retry.";
        }
      })();
    }
  } else if (!curve) $("#assets").textContent = shard.data;
}
const jump = (idx) => {
  location.hash = "daily";
  choose(idx).catch((err) => ($("#notice").textContent = err.message));
};
$("#picker").onchange = () => jump(Number($("#picker").value));
$("#back").onclick = () =>
  jump((Number($("#picker").value) + catalog.length - 1) % catalog.length);
$("#forward").onclick = () =>
  jump((Number($("#picker").value) + 1) % catalog.length);
$("#practice").onclick = () => {
  if (!practiceMode)
    jump(
      Math.max(
        0,
        catalog.findIndex((s) => s.id === shard.id),
      ),
    );
};
$("#research").onclick = () => {
  if (practiceMode) jump(-1);
};
let feed,
  feedTime = 0,
  polling = false;
const countText = (n, word, plural = word + "s") =>
  n.toLocaleString() + " " + (n === 1 ? word : plural);
const roundTime = (value) =>
  new Date(value).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
function renderFeed(value) {
  feed = value;
  feedTime = Date.now();
  const round = value?.current,
    current = round && round.id === openShard?.id ? openShard : null;
  const closed = Date.parse(current?.closes) <= Date.now();
  const eligible =
    current &&
    !closed &&
    !liveRows.some((r) => r.shard_id === current.id) &&
    !practiceRows().some((r) => r.shard_id === current.id);
  $("#ticker").hidden = !value;
  $("#roundLabel").textContent = current
    ? "Open · " + current.id
    : value
      ? "Between rounds"
      : "Activity unavailable";
  $("#roundQuestion").textContent =
    current?.question ||
    (value ? "No round open right now" : "We couldn’t load the research feed.");
  $("#participation").textContent = current
    ? countText(round.replies, "reply", "replies") +
      " · " +
      countText(round.families, "model family", "model families") +
      " · Closes " +
      roundTime(current.closes)
    : "";
  $("#roundHint").textContent = current
    ? eligible
      ? "Use a fresh AI chat. Sign in to submit one independent reply. Verdicts stay sealed until closing."
      : "This round is closed or you’ve already worked on this shard. You can still follow the results."
    : value?.next_open
      ? "Next round opens " + roundTime(value.next_open) + "."
      : "You can still explore the practice collection.";
  $("#join").hidden = !current;
  $("#copyRound").hidden = $("#inspectRound").hidden = !eligible;
  $("#inspectRound").onclick = () => {
    if (eligible && Date.parse(current.closes) > Date.now())
      viewPrompt(current.prompt);
    else refreshFeed();
  };
  $("#tryPractice").hidden = !!current;
  $("#counts").hidden = !value;
  $("#recent").textContent = value
    ? "No rounds have closed yet. Group verdicts appear after scoring."
    : "Refresh to check again.";
  $("#updated").textContent = value
    ? "Updated " +
      new Date(value.as_of).toLocaleTimeString() +
      " · Checks every minute"
    : "";
  if (!value) return;
  $("#ticker").textContent =
    (current
      ? "Open now · " +
        current.id +
        " · " +
        countText(round.replies, "research reply", "research replies")
      : "Research activity") + " →";
  $("#counts").innerHTML = [
    [value.replies, "Total replies"],
    [value.scheduled, "Scheduled"],
    [value.awaiting, "To score"],
    [value.scored, "Scored"],
    [value.followups, "Follow-ups"],
  ]
    .map(
      ([n, label]) =>
        "<div><strong>" + html(n) + "</strong>" + label + "</div>",
    )
    .join("");
  if (value.recent.length)
    $("#recent").innerHTML = value.recent
      .map((r) => {
        const outcome = !r.scored
          ? "Awaiting scoring"
          : !r.replies
            ? "No replies"
            : outcomeLabel(r.verdict, r.replies);
        return (
          '<div class="roundEntry"><div><b>' +
          html(r.id) +
          "</b><small>" +
          html(roundTime(r.closes)) +
          "</small></div><div>" +
          html(countText(r.replies, "reply", "replies")) +
          "<small>" +
          html(countText(r.families, "family", "families")) +
          "</small></div><strong>" +
          html(outcome) +
          (r.followup ? "<small>Follow-up queued</small>" : "") +
          "</strong></div>"
        );
      })
      .join("");
  $("#join").onclick = () => jump(-1);
  $("#copyRound").onclick = async () => {
    if (
      !eligible ||
      current !== openShard ||
      Date.parse(current.closes) <= Date.now()
    )
      return refreshFeed();
    try {
      await copyText(current.prompt);
      $("#updated").textContent =
        current.format === "plates"
          ? "Copied. Open the round to save and attach the images."
          : "Copied. Paste into a fresh AI chat, then open the round to return the reply.";
    } catch {
      viewPrompt(current.prompt);
      $("#select").click();
    }
  };
}
async function refreshFeed() {
  if (!live || polling) return;
  polling = true;
  $("#refreshFeed").disabled = true;
  try {
    const data = await api("/functions/v1/intake", { action: "home" }, false);
    check(data.activity, "Missing activity");
    if (data.shard)
      check(
        (await digest(data.shard.data)) === data.shard.hash,
        "Invalid daily data",
      );
    openShard = data.shard ? plateLinks(data.shard) : null;
    available = true;
    entries = data.entries;
    renderFeed(data.activity);
    logbook();
  } catch {
    $("#updated").textContent =
      "Update failed. " +
      (feed
        ? "Showing the last counts from " + roundTime(feed.as_of) + "."
        : "Try again shortly.");
    if (openShard && Date.parse(openShard.closes) <= Date.now()) {
      $("#inspectRound").hidden =
        $("#copyRound").hidden =
        $("#join").hidden =
        $("#ticker").hidden =
          true;
      $("#roundLabel").textContent = "Last round ended";
    }
  } finally {
    polling = false;
    $("#refreshFeed").disabled = false;
  }
}
$("#refreshFeed").onclick = refreshFeed;
$("#tryPractice").onclick = () => jump(0);
const refreshVisible = () => {
  if (!document.hidden && location.hash === "#activity") refreshFeed();
};
document.addEventListener("visibilitychange", refreshVisible);
setInterval(refreshVisible, 60000);
async function init() {
  $("#research").disabled = true;
  const requested = new URLSearchParams(location.search)
    .get("shard")
    ?.toLowerCase();
  const dataPromise = live
    ? call("home").catch(() => null)
    : Promise.resolve(null);
  catalog = await loadPractice();
  if ($("#reply").value) matchIncoming();
  $("#picker").replaceChildren(
    ...catalog.map((s, i) => new Option(describe(s), i)),
  );
  $("#picker").disabled = false;
  const selected = Math.max(
    0,
    catalog.findIndex((s) => shortId(s).toLowerCase() === requested),
  );
  const keepRaw = $("#raw").value,
    prior = shard?.id,
    priorResearch = !practiceMode;
  if (requested !== "research") await choose(selected);
  const data = await dataPromise;
  available = !!data;
  $("#research").disabled = false;
  if (data) {
    entries = data.entries;
    liveRows = data.history;
    if (data.shard) {
      check(
        (await digest(data.shard.data)) === data.shard.hash,
        "Invalid daily data",
      );
      openShard = plateLinks(data.shard);
    } else openShard = null;
  } else if (live)
    $("#notice").textContent =
      "Live feed unavailable. Practice is available on this device.";
  if ($("#reply").value && $("#saveVisit").disabled) matchIncoming();
  renderFeed(data?.activity);
  if (requested === "research") {
    await choose(openShard ? -1 : selected);
    if (!openShard)
      $("#notice").textContent = data
        ? "No open shard right now. Practice is available."
        : "Research unavailable. Please try again.";
    if (priorResearch && prior === shard.id && keepRaw && !practiceMode) {
      $("#raw").value = keepRaw;
      $("#raw").oninput();
    }
  }
  if (!openShard && data)
    $("#notice").textContent =
      "No open shard right now. Practice is available.";
  if (openShard && practiceMode)
    $("#research").title = "Today’s shard · " + shortId(openShard);
  logbook();
}
sky();
window.onresize = () => {
  sky();
  if (shard?.format === "curve") plot(shard.data);
};
async function startApp() {
  try {
    if (live) {
      const params = new URLSearchParams(location.hash.slice(1));
      if(params.has("credit_verify")){
        window.history.replaceState(null,"",location.pathname+"#participate");
        creditLink(params.get("credit_verify"));
        params.delete("credit_verify");
      }
      const query = new URLSearchParams(location.search);
      const ownerSetup = query.get("owner") === "1";
      const failed =
        params.has("error") ||
        params.has("error_code") ||
        query.has("error") ||
        query.has("error_code");
      const returned = params.has("access_token") && !failed;
      if (returned || failed || ownerSetup) {
        window.history.replaceState(
          null,
          "",
          location.pathname +
            (ownerSetup ? "?owner=1&shard=research" : "?shard=research"),
        );
      }
      if (returned) remember(Object.fromEntries(params));
      else if (query.get("switch") === "1" && query.has("researcher") && !ownerSetup) {
        // A new email signs into its own tab. Keep the owner's device credential intact.
        session = null;
      } else session = await loadSession();
      watchSignOut(session, () => location.reload());
      if (
        session &&
        !isOwnerSession(session) &&
        session.expires_at < Date.now() / 1000 + 60
      ) {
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
      if (query.has("researcher") && !returned && !failed && !ownerSetup) {
        if (session) return location.replace("./researchers.html");
        await login();
      }
      if (returned || ownerSetup) {
        if (session) {
          try {
            const user = isOwnerSession(session)
              ? await ownerSession("user", session)
              : await api("/auth/v1/user");
            if (!user?.email_confirmed_at) remember(null);
          } catch (err) {
            if ([401, 403].includes(err.status)) {
              if (isOwnerSession(session)) await forgetDevice(session);
              remember(null);
            } else {
              modal(
                "Check your connection",
                '<p>We couldn’t verify your session. Keep this tab open and retry without sending another email.</p><button id="retryVerification">Try again</button>',
              );
              $("#retryVerification").onclick = () =>
                location.replace("./?owner=1");
              return;
            }
          }
        }
        if (session && returned) {
          const state = await call("setup_status").catch(() => null);
          if (state?.needs_enrollment === true) {
            location.replace(setupURL);
            return;
          }
          signedIn();
        } else if (session && ownerSetup) {
          location.replace(setupURL);
          return;
        } else await login(ownerSetup, !session && returned);
      } else if (failed) await login(false, true);
    }
    await init();
  } catch (err) {
    $("#question").textContent = "Could not load the shard";
    $("#notice").textContent = err.message;
    $("#work").hidden = $("#plot").hidden = true;
  }
}
await startApp();
