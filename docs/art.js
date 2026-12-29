function canvas(el) {
  const { width: w, height: h } = el.getBoundingClientRect(),
    k = Math.min(devicePixelRatio || 1, 2);
  const c = el.getContext("2d");
  el.width = w * k;
  el.height = h * k;
  c.scale(k, k);
  return { c, w, h };
}
export function sky() {
  const { c, w, h } = canvas(document.querySelector("#sky"));
  const small = w < 761,
    X = small ? w * 0.99 : w * 0.5 + Math.min(385, w * 0.34),
    Y = small ? 210 : 228,
    r = small ? 75 : 132;
  let seed = 31991;
  const rand = () =>
    (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
  function halo(x, y, size, color) {
    const g = c.createRadialGradient(x, y, 0, x, y, size);
    g.addColorStop(0, color);
    g.addColorStop(1, "transparent");
    c.fillStyle = g;
    c.fillRect(x - size, y - size, size * 2, size * 2);
  }
  halo(X, Y, r * 3.5, "#264575");
  halo(X - r, Y - r * 0.5, 1.8 * r, "#94524988");
  for (let i = 0; i < w * 0.78; i++) {
    let x = rand() * w,
      y = rand() * h,
      a = rand();
    c.fillStyle = "rgba(199,224,255," + a * 0.63 + ")";
    c.fillRect(x, y, a * 1.7, a * 1.7);
    if (a > 0.99) {
      halo(x, y, 11, "#acd7ff66");
      c.fillRect(x - 4, y, 9, 0.7);
      c.fillRect(x, y - 4, 0.7, 9);
    }
  }
  c.save();
  c.translate(X, Y);
  c.rotate(-0.29);
  function rings(front) {
    for (let i = 0; i < 420; i++) {
      const rad = r * (1.22 + i / 375);
      if ((i > 222 && i < 241) || (i > 340 && i < 350)) continue;
      c.beginPath();
      c.ellipse(
        0,
        0,
        rad,
        rad * 0.204,
        0,
        front ? 0 : Math.PI,
        front ? Math.PI : Math.PI * 2,
      );
      c.lineWidth = 0.6;
      c.strokeStyle =
        "rgba(255,205,169," + rand() * (i < 220 ? 0.38 : 0.18) + ")";
      c.stroke();
    }
  }
  rings(false);
  c.save();
  c.beginPath();
  c.arc(0, 0, r, 0, Math.PI * 2);
  c.clip();
  let g = c.createLinearGradient(-r * 0.75, -r * 0.72, r * 0.5, r * 0.72);
  ["#ffe7ba", "#eea779", "#966677", "#3b3956", "#191e36", "#0a1022"].forEach(
    (color, i) => g.addColorStop([0, 0.13, 0.33, 0.54, 0.74, 1][i], color),
  );
  c.fillStyle = g;
  c.fillRect(-r, -r, 2 * r, 2 * r);
  for (let i = -r; i < r; i += 0.55) {
    c.beginPath();
    c.ellipse(0, i, 1.12 * r, 0.19 * r, 0, 0, Math.PI);
    c.strokeStyle =
      (Math.sin(i * 0.18) + Math.sin(i * 0.5) * 0.4 > 0
        ? "rgba(255,234,198,"
        : "rgba(44,12,37,") +
      rand() * 0.14 +
      ")";
    c.lineWidth = rand() * 2;
    c.stroke();
  }
  g = c.createRadialGradient(
    r * 0.28,
    r * 0.48,
    0,
    r * 0.22,
    r * 0.36,
    r * 1.3,
  );
  g.addColorStop(0, "#090f20");
  g.addColorStop(0.6, "#0e1529dd");
  g.addColorStop(0.94, "#18213b11");
  g.addColorStop(1, "#ffdda588");
  c.fillStyle = g;
  c.fillRect(-r, -r, 2 * r, 2 * r);
  c.restore();
  rings(true);
  c.restore();
  halo(X - r * 0.82, Y - r * 0.57, 35, "#ffe0c3aa");
  const fade = c.createLinearGradient(0, 0, 0, h);
  fade.addColorStop(0.47, "#080f1b00");
  fade.addColorStop(1, "#080f1b");
  c.fillStyle = fade;
  c.fillRect(0, 0, w, h);
  if (small) {
    const shade = c.createLinearGradient(0, 0, w, 0);
    shade.addColorStop(0, "#080f1b88");
    shade.addColorStop(0.64, "#080f1baf");
    shade.addColorStop(1, "#080f1b22");
    c.fillStyle = shade;
    c.fillRect(0, 0, w, h);
  }
}
export function plot(data) {
  const points = data
      .trim()
      .split("\n")
      .map((row) => row.split(",").map(Number)),
    el = document.querySelector("#curve"),
    tip = document.querySelector("#tip");
  const { c, w, h } = canvas(el);
  if (!w) return;
  const end = points.at(-1)[0],
    values = points.map((p) => p[1]),
    hi = Math.max(1, ...values),
    lo = Math.min(-1, ...values),
    unit = Math.pow(10, Math.floor(Math.log10((hi - lo) / 3))),
    step = Math.ceil((hi - lo) / (unit * 3)) * unit;
  const left = 56,
    right = w - 15,
    bottom = h - 33,
    top = 15,
    x = (d) => left + (d / end) * (right - left),
    y = (f) => top + ((hi - f) / (hi - lo)) * (bottom - top);
  document.querySelector("#stats").textContent =
    points.length + " points · " + end.toFixed(1) + " days";
  c.font = "10px monospace";
  c.fillStyle = "#a1b4c9";
  c.textAlign = "right";
  for (let i = Math.ceil(lo / step) * step; i <= hi; i += step) {
    c.fillText(i === 0 ? "0 ppm" : i, left - 9, y(i) + 3);
    c.fillStyle = "#2a394b";
    c.fillRect(left, y(i), right - left, 1);
    c.fillStyle = "#a1b4c9";
  }
  c.textAlign = "center";
  const stride = Math.ceil(end / (w < 540 ? 4 : 9));
  for (let t = 0; t <= end; t += stride) {
    c.fillText(t === 0 ? "Day 0" : t, x(t), h - 10);
    c.fillStyle = "#8097ac26";
    c.fillRect(x(t), top - 5, 1, bottom - top + 12);
    c.fillStyle = "#a1b4c9";
  }
  c.beginPath();
  for (const [t, f] of points) c.lineTo(x(t), y(f));
  c.strokeStyle = "#75dbc943";
  c.stroke();
  for (const [t, f] of points) {
    c.beginPath();
    c.fillStyle = "#96efdd";
    c.arc(x(t), y(f), w < 550 ? 1.14 : 1.7, 0, 7);
    c.fill();
  }
  el.onpointermove = el.onpointerdown = (e) => {
    const px = e.clientX - el.getBoundingClientRect().left,
      [t, f] = points.reduce((a, b) =>
        Math.abs(x(a[0]) - px) < Math.abs(x(b[0]) - px) ? a : b,
      );
    tip.textContent = "Day " + t + " · " + f + " ppm";
    tip.hidden = false;
    tip.style.left = Math.max(0, Math.min(w - tip.offsetWidth, px - 70)) + "px";
  };
  el.onpointerleave = () => (tip.hidden = true);
}
