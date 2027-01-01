// Only the same bytes and question already delivered to this researcher.
import { decode } from "fast-png";
import { check, digest } from "./core.js";
import { median } from "./curves.js";

const round = (n) => +n.toFixed(3);
function aperture(data, side, [x, y]) {
  const samples = [],
    sky = [];
  for (let j = -12; j <= 12; j++)
    for (let i = -12; i <= 12; i++) {
      const r = i * i + j * j,
        v = data[3 * ((y + j) * side + x + i)];
      if (r <= 64) samples.push([i, j, v, r]);
      if (r >= 100 && r <= 144) sky.push(v);
    }
  const base = median(sky),
    sigma = Math.max(1, 1.4826 * median(sky.map((v) => Math.abs(v - base))));
  let sx = 0,
    sy = 0,
    weight = 0,
    flux = 0,
    inner = 0,
    clipped = 0,
    peak = 0;
  for (const [i, j, v, r] of samples) {
    const net = v - base,
      w = Math.max(0, net - 2.5 * sigma);
    weight += w;
    sx += i * w;
    sy += j * w;
    peak = Math.max(peak, net);
    flux += net;
    if (r <= 25) inner += net;
    if (v === 255) clipped++;
  }
  const dx = weight ? sx / weight : 0,
    dy = weight ? sy / weight : 0;
  const ok =
    peak > 6 * sigma && weight > 2 * peak && Math.hypot(dx, dy) < 5 && flux > 0;
  return {
    detected: ok,
    centroid: ok ? [round(x + dx), round(y + dy)] : null,
    shift: ok ? [round(dx), round(dy)] : null,
    flux8: flux,
    flux5: inner,
    sky: base,
    sky_noise: round(sigma),
    clipped,
  };
}
export async function plateReport(s, files) {
  check(
    s.format === "plates" &&
      s.data.endsWith("\n") &&
      (await digest(s.data)) === s.hash &&
      files.length === 7 &&
      s.data ===
        s.id +
          "\n" +
          files
            .map(
              (f, i) =>
                (i === 6 ? "reference" : "ABCDEF"[i]) + " " + f.sha256 + "\n",
            )
            .join(""),
    "Invalid plate manifest",
  );
  const points = [...s.question.matchAll(/\((\d+),(\d+)\)/g)].map((m) => [
    +m[1],
    +m[2],
  ]);
  const side = points[0]?.[0] * 2 + 1;
  check(
    [3, 4].includes(points.length) &&
      side <= 1201 &&
      points[0][0] === points[0][1] &&
      points.every(
        (p, k) =>
          p.every((v) => v >= 13 && v < side - 13) &&
          points
            .slice(0, k)
            .every((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) > 28),
      ),
    "Invalid plate geometry",
  );
  const epochs = [];
  for (const [i, f] of files.entries()) {
    const bytes = Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0));
    check((await digest(bytes)) === f.sha256, "Image hash mismatch");
    if (i === 6) continue;
    const header = new DataView(bytes.buffer);
    check(
      header.getUint32(16) === side && header.getUint32(20) === side,
      "Invalid image size",
    );
    const img = decode(bytes);
    check(
      img.width === side &&
        img.height === side &&
        img.depth === 8 &&
        img.channels === 3,
      "Unexpected image format",
    );
    const stars = points.map((p) => aperture(img.data, side, p));
    epochs.push({
      label: "ABCDEF"[i],
      stars,
      ratios: stars
        .slice(1)
        .map((c) =>
          stars[0].detected && c.detected
            ? round(stars[0].flux8 / c.flux8)
            : null,
        ),
    });
  }
  return {
    engine: "Shardwork PNG aperture 1.0",
    id: s.id,
    hash: s.hash,
    sha256_verified: true,
    final_lf: true,
    verified_pngs: 7,
    method:
      "A–F only. Reference marks A. Stars in order T then controls. Zero-based x,y, shift from nominal in pixels. Background-subtracted sums at radii 8 and 5 px, sky median and MAD noise at 10–12 px, clipped counts at 255. Ratios use radius 8, T divided by each control. Stretched display pixels, not calibrated magnitudes. Check alignment, clipping, aperture dependence and control stability.",
    nominal: points,
    epochs,
  };
}
