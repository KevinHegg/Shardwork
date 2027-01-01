import { check, digest } from "./core.js";
import { header, lightcurve, median } from "./curves.js";
import { rpc } from "./server.js";

const base = "https://stpubdata.s3.amazonaws.com/";
export function verifiedRows(bytes, job, segment) {
  const primary = header(bytes),
    p = primary.h;
  const { h } = header(bytes, primary.offset);
  const tess = job.archive === "TESS",
    k2 = job.archive === "K2";
  check(
    p.SIMPLE === "T" &&
      +p.NAXIS === 0 &&
      h.EXTNAME === "LIGHTCURVE" &&
      +h.BJDREFI === (tess ? 2457000 : 2454833) &&
      +h.BJDREFF === 0 &&
      (tess
        ? +p.SECTOR === (segment ?? 1)
        : (k2
            ? +p.CAMPAIGN === (segment ?? 5)
            : +p.QUARTER === (segment ?? 5)) && p.OBSMODE === "long cadence"),
    "Observation mismatch",
  );
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let start = 0,
    units = 0;
  while (start < bytes.length) {
    const { h, offset } = header(bytes, start);
    check(h.CHECKSUM && ++units <= 8 && +h.NAXIS <= 3, "Invalid HDU");
    let cells = +h.NAXIS ? 1 : 0;
    for (let i = 1; i <= +h.NAXIS; i++) cells *= +h["NAXIS" + i];
    const size = ((cells + Number(h.PCOUNT || 0)) * Math.abs(+h.BITPIX)) / 8;
    const end = offset + 2880 * Math.ceil(size / 2880);
    check(
      end > start &&
        end <= bytes.length &&
        (+h.GCOUNT === 1 || (start === 0 && end === offset)),
      "Bad FITS size",
    );
    let sum = 0;
    for (let i = start; i < end; i += 4) sum += view.getUint32(i);
    check(sum > 0 && sum % 4294967295 === 0, "FITS checksum");
    start = end;
  }
  check(start === bytes.length && units >= 2, "Missing HDU");
  return lightcurve(bytes, job.target);
}
export function unpack(bytes, job) {
  const tess = job.archive === "TESS",
    k2 = job.archive === "K2";
  let rows = verifiedRows(bytes, job);
  const origin = rows[0][0];
  if (
    rows.length < (tess ? 11000 : k2 ? 2300 : 3300) ||
    rows.at(-1)[0] - origin < (tess ? 21 : k2 ? 60 : 75) ||
    rows.some(
      ([t], i) => i && (t - rows[i - 1][0] <= 1e-6 || t - rows[i - 1][0] > 8),
    )
  )
    return null;
  if (tess) {
    const bins = new Map();
    for (const [t, y] of rows) {
      const key = Math.floor((t - origin) * 144),
        b = bins.get(key) || [0, 0, 0];
      b[0] += t;
      b[1] += y;
      b[2]++;
      bins.set(key, b);
    }
    rows = [...bins.values()]
      .filter((b) => b[2] >= 4)
      .map(([t, y, n]) => [t / n, y / n]);
    if (rows.length < 2400) return null;
  }
  const m = median(rows.map((r) => r[1]));
  const scatter =
    (1048400 *
      median(rows.slice(1).map((r, i) => Math.abs(r[1] - rows[i][1])))) /
    m;
  if (
    !(scatter > 0 && scatter < (tess ? 2000 : 1200)) ||
    rows.length > 5000 ||
    rows.some((r) => Math.abs(r[1] / m - 1) >= 100)
  )
    return null;
  const data = rows
    .map(
      ([t, y]) =>
        (t - rows[0][0]).toFixed(6) +
        "," +
        Math.round(1e6 * (y / m - 1)) +
        "\n",
    )
    .join("");
  return data.length < 80000 ? { data, origin: rows[0][0] } : null;
}
export async function product(job) {
  check(
    /^(kepler|tess|k2)\/public\/[a-zA-Z0-9_./-]+\.fits$/.test(job.product) &&
      !job.product.includes("..") &&
      job.product.startsWith(job.archive.toLowerCase() + "/"),
    "Invalid manifest path",
  );
  const response = await fetch(base + job.product, {
    redirect: "error",
    signal: AbortSignal.timeout(25000),
  });
  const retry = response.headers.get("retry-after");
  if (retry !== null || [403, 429, 503].includes(response.status)) {
    const wait =
      retry &&
      (/^\d+$/.test(retry)
        ? Number(retry)
        : Math.ceil((Date.parse(retry) - Date.now()) / 1000));
    return {
      result: "pause",
      delay_seconds: Math.min(2147483647, Math.max(3600, wait || 0)),
    };
  }
  if (response.status === 404) return { result: "skip" };
  check(
    response.ok && +response.headers.get("content-length") <= 5000000,
    "Fetch failed",
  );
  const reader = response.body.getReader(),
    buffer = new Uint8Array(5000000);
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (n + value.length > buffer.length) {
      await reader.cancel();
      throw Error("Too large");
    }
    buffer.set(value, n);
    n += value.length;
  }
  const bytes = buffer.subarray(0, n),
    source_sha = await digest(bytes);
  check(!job.expected || source_sha === job.expected, "Product changed");
  return { bytes, source_sha };
}
export async function collect(job) {
  const file = await product(job);
  if (file.result) return file;
  const { bytes, source_sha } = file;
  const curve = unpack(bytes, job);
  if (!curve) return { result: "skip" };
  return {
    result: "loaded",
    packet: {
      ...curve,
      source_sha,
      target: job.target,
      archive: job.archive,
      sha: await digest(curve.data),
    },
  };
}
export async function restock() {
  const job = await rpc("restock_claim");
  if (!job) return { status: "idle" };
  let out;
  try {
    out = await collect(job);
  } catch {
    out = { result: "retry" };
  }
  let loaded;
  try {
    loaded = await rpc("restock_finish", {
      ticket: job.lease,
      packet: null,
      delay_seconds: 0,
      ...out,
    });
  } catch (e) {
    await rpc("restock_error", {
      ticket: job.lease,
      stage: out.result,
      category: e.category || "transport",
    });
    throw Error("Warehouse receipt unavailable");
  }
  return {
    status: loaded ? "loaded" : out.result === "loaded" ? "skip" : out.result,
  };
}
