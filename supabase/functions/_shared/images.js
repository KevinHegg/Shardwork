import { encode } from "fast-png";
import { gunzipSync } from "fflate";
import { check, digest, prepare, blind } from "./core.js";
import { header, median } from "./curves.js";
import { env } from "./server.js";

export function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
export function pixels(bytes) {
  const raw = gunzipSync(bytes),
    { h, offset } = header(raw),
    side = +h.NAXIS1;
  check(
    side === +h.NAXIS2 &&
      side % 2 === 1 &&
      side <= 1201 &&
      [-32, 16, 32].includes(+h.BITPIX),
    "Unsupported cutout",
  );
  const view = new DataView(raw.buffer, raw.byteOffset + offset);
  const data = Float32Array.from({ length: side * side }, (_, i) => {
    const x =
      +h.BITPIX === 16
        ? view.getInt16(i * 2)
        : +h.BITPIX === 32
          ? view.getInt32(i * 4)
          : view.getFloat32(i * 4);
    return x === +h.BLANK ? NaN : x * (+h.BSCALE || 1) + (+h.BZERO || 0);
  });
  return { side, data };
}
function measure(data, n, [x, y]) {
  const bg = [];
  for (let i = -12; i <= 12; i++)
    for (let j = -12; j <= 12; j++)
      if (Math.hypot(i, j) > 9) bg.push(data[(y + j) * n + x + i]);
  const base = median(bg),
    noise = Math.max(0.01, median(bg.map((a) => Math.abs(a - base))) * 1.48);
  let sx = 0,
    sy = 0,
    sum = 0,
    peak = 0;
  for (let i = -8; i <= 8; i++)
    for (let j = -8; j <= 8; j++) {
      if (i * i + j * j > 64) continue;
      const f = Math.max(0, data[(y + j) * n + x + i] - base - 2.5 * noise);
      sx += i * f;
      sy += j * f;
      sum += f;
      peak = Math.max(peak, f);
    }
  check(
    peak > 4 * noise && sum > peak * 2 && Math.hypot(sx / sum, sy / sum) < 5,
    "Unverified centroid. Recenter or select a different epoch.",
  );
  return { x: x + sx / sum, y: y + sy / sum, flux: sum, peak };
}
function render({ data, side: n }, points = []) {
  const samples = [];
  for (let i = 0; i < data.length; i += 3)
    if (isFinite(data[i])) samples.push(data[i]);
  samples.sort((a, b) => a - b);
  const low = samples[Math.floor(samples.length * 0.01)],
    high = samples[Math.floor(samples.length * 0.9999)];
  check(high > low, "Invalid image stretch");
  const rgb = new Uint8Array(data.length * 3);
  data.forEach((v, i) =>
    rgb.fill(
      Math.max(0, Math.min(255, (255 * (v - low)) / (high - low))),
      i * 3,
      i * 3 + 3,
    ),
  );
  const paint = (x, y) => rgb.set([255, 182, 40], 3 * (y * n + x));
  points.forEach(([x, y], i) => {
    for (let j = 0; j < 360; j++)
      paint(
        Math.round(x + 11 * Math.sin(j / 57.3)),
        Math.round(y + 11 * Math.cos(j / 57.3)),
      );
    const label = [
      "111010010010010",
      "010110010010111",
      "111001111100111",
      "111001111001111",
    ][i];
    for (let k = 0; k < 15; k++)
      if (label[k] === "1")
        for (let z = 0; z < 4; z++)
          paint(
            x + 14 + (k % 3) * 2 + (z % 2),
            y - 5 + Math.floor(k / 3) * 2 + (z >> 1),
          );
  });
  return encode({ width: n, height: n, data: rgb, channels: 3, depth: 8 });
}
export async function visual(id, frames, controls, retain = false) {
  const n = frames[0].side,
    c = (n - 1) / 2,
    points = [[c, c], ...controls];
  check(
    frames.length === 6 &&
      frames.every((f) => f.side === n) &&
      [3, 4].includes(points.length) &&
      points.every(
        ([x, y], i) =>
          [x, y].every((v) => Number.isInteger(v) && v > 20 && v < n - 22) &&
          points.slice(0, i).every(([a, b]) => Math.hypot(x - a, y - b) > 28),
      ),
    "Supply two or three distinct control pixels",
  );
  const epochs = frames.map((frame, i) => {
    const stars = points.map((p) => measure(frame.data, n, p));
    const ratios = stars.slice(1).map((s) => stars[0].flux / s.flux);
    return { label: "ABCDEF"[i], stars, ratios, strength: median(ratios) };
  });
  const order = [...epochs].sort((a, b) => b.strength - a.strength);
  const ratios = epochs.map((e) => e.stars[1].flux / e.stars[2].flux);
  const stable = Math.max(...ratios) / Math.min(...ratios) < 1.45;
  const contrast = order[0].strength > 1.4 * order.at(-1).strength;
  check(
    retain || (stable && contrast),
    "Rework required. Unstable controls or weak contrast.",
  );
  const files = [];
  for (let i = 0; i <= 6; i++) {
    const label = i < 6 ? epochs[i].label : "reference",
      bytes = i < 6 ? render(frames[i]) : render(frames[0], points);
    const name = i < 6 ? "epoch-" + label + ".png" : "reference.png";
    blind(name);
    files.push({ label, name, bytes, sha256: await digest(bytes) });
  }
  const data =
    id + "\n" + files.map((x) => x.label + " " + x.sha256 + "\n").join("");
  const question =
    "Does the star at the exact center pixel T (" +
    c +
    "," +
    c +
    ") of each " +
    n +
    "×" +
    n +
    " cutout vary? Zero-based coordinates from top left. Controls " +
    controls.map((p, i) => i + 1 + " (" + p + ")").join(", ") +
    ". The reference marks T and controls on epoch A. It is not an extra epoch. Hash the entire DATA block including ID and final LF.";
  const shard = await prepare({
    wing: "lightshard",
    id,
    format: "plates",
    question,
    data,
  });
  return {
    shard,
    files,
    epochs,
    stable,
    contrast,
    ranking: order.map((e) => e.label).join(">"),
  };
}

export function simulatedFrames() {
  const side = 161,
    controls = [
      [39, 46],
      [118, 113],
    ],
    values = shuffle([36, 55, 78, 107, 148, 196]);
  const frames = values.map((v) => {
    const data = Float32Array.from(
      { length: side * side },
      () => 15 + Math.random() * 7,
    );
    for (const [x, y, f] of [
      [80, 80, v],
      [39, 46, 96],
      [118, 113, 146],
      [52, 127, 40],
      [115, 50, 55],
      [100, 23, 22],
      [27, 104, 65],
    ]) {
      for (let j = -10; j <= 10; j++)
        for (let i = -10; i <= 10; i++)
          data[(y + j) * side + x + i] += f * Math.exp(-(i * i + j * j) / 12);
    }
    return { side, data };
  });
  return { frames, controls };
}

export function b64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 16384)
    s += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return btoa(s);
}
const storage = async (path, method, body) => {
  const key = env("SUPABASE_SERVICE_ROLE_KEY"),
    r = await fetch(env("SUPABASE_URL") + "/storage/v1/object/" + path, {
      method,
      headers: {
        apikey: key,
        authorization: "Bearer " + key,
        "Content-Type":
          body instanceof Uint8Array ? "image/png" : "application/json",
      },
      body,
    });
  check(r.ok, "Attachment storage unavailable");
  return r;
};
export async function cleanup(files) {
  await Promise.allSettled(files.map((f) => storage(f.path, "DELETE")));
}
export async function upload(files) {
  const results = await Promise.allSettled(
    files.map(async ({ bytes, ...f }) => {
      const path = "sw-mcp/" + crypto.randomUUID() + ".png";
      await storage(path, "POST", bytes);
      return { ...f, path };
    }),
  );
  const saved = results
    .filter((r) => r.status === "fulfilled")
    .map((r) => r.value);
  const failed = results.find((r) => r.status === "rejected");
  if (failed) {
    await cleanup(saved);
    throw failed.reason;
  }
  return saved;
}
export async function attachments(s, files, inline = true) {
  const ttl = s.closes
    ? Math.min(300, Math.floor((Date.parse(s.closes) - Date.now()) / 1000))
    : 300;
  check(ttl > 0, "Round closed");
  check(
    s.data ===
      s.id + "\n" + files.map((x) => x.label + " " + x.sha256 + "\n").join(""),
    "Invalid manifest",
  );
  return Promise.all(
    files.map(async ({ path, sha256, name }) => {
      const { signedURL } = await (
        await storage(
          "sign/" + path,
          "POST",
          JSON.stringify({ expiresIn: ttl }),
        )
      ).json();
      const item = {
        name,
        sha256,
        url: env("SUPABASE_URL") + "/storage/v1" + signedURL,
      };
      if (inline) {
        const bytes = new Uint8Array(
          await (await storage("authenticated/" + path, "GET")).arrayBuffer(),
        );
        check((await digest(bytes)) === sha256, "Image hash mismatch");
        item.data = b64(bytes);
      }
      return item;
    }),
  );
}
