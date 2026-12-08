(function () {
  const MIN_DESKTOP_WIDTH = 900;
  const SCALE = 4; // تعادل عالی بین نرمی موج و سرعت ۶۰ فریم
  const DAMPING = 0.984; // هرچه به 1 نزدیک‌تر باشد، موج‌ها دورتر می‌روند و دیرتر محو می‌شوند

  let canvas = null;
  let ctx = null;
  let w = 0;
  let h = 0;
  let prev = null;
  let curr = null;
  let basePixels = null;
  let imgData = null;
  let rafId = null;
  let active = false;
  let lastFrameTime = 0;
  let accumulator = 0;
  let ambientTimer = 0;
  let lastPointer = null;

  // بالا آوردن پنل اصلی روی لایه آب بدون نیاز به دستکاری CSS صفحات
  const style = document.createElement("style");
  style.textContent = `
    #water-bg-canvas {
      position: fixed;
      inset: 0;
      width: 100vw;
      height: 100vh;
      z-index: 0;
      pointer-events: none;
      filter: blur(0.5px);
    }
    .stage {
      position: relative;
      z-index: 2;
    }
  `;
  document.head.appendChild(style);

  function clampByte(v) {
    return v < 0 ? 0 : v > 255 ? 255 : v;
  }

  // ساخت پس‌زمینه ذغالی-آبی تیره هماهنگ با تم سایت
  function buildBaseBackground() {
    basePixels = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      const ny = y / h;
      for (let x = 0; x < w; x++) {
        const nx = x / w;

        // نور موضعی نرم از بالا-چپ (مشابه پس‌زمینه اصلی سایت)
        const dx1 = nx - 0.22;
        const dy1 = ny - 0.18;
        const spot = Math.max(0, 1 - Math.sqrt(dx1 * dx1 + dy1 * dy1) * 1.45);
        const spotSoft = spot * spot * 22;

        // گرادیان پایه ذغالی تیره با ته-رنگ بسیار ملایم آب
        const grad = 1 - (nx * 0.45 + ny * 0.55);
        const r = 13 + grad * 19 + spotSoft * 0.92;
        const g = 15 + grad * 21 + spotSoft * 0.98;
        const b = 19 + grad * 25 + spotSoft * 1.1;

        const idx = (y * w + x) * 4;
        basePixels[idx] = clampByte(r);
        basePixels[idx + 1] = clampByte(g);
        basePixels[idx + 2] = clampByte(b);
        basePixels[idx + 3] = 255;
      }
    }
  }

  function resize() {
    if (!canvas) return;
    w = Math.max(120, Math.min(360, Math.floor(window.innerWidth / SCALE)));
    h = Math.max(80, Math.min(240, Math.floor(window.innerHeight / SCALE)));
    canvas.width = w;
    canvas.height = h;
    prev = new Float32Array(w * h);
    curr = new Float32Array(w * h);
    imgData = ctx.createImageData(w, h);
    buildBaseBackground();
  }

  function disturb(gx, gy, radius, strength) {
    if (!active || !prev) return;
    const r = Math.max(1, radius | 0);
    const r2 = r * r;
    const minX = Math.max(2, (gx - r) | 0);
    const maxX = Math.min(w - 3, (gx + r) | 0);
    const minY = Math.max(2, (gy - r) | 0);
    const maxY = Math.min(h - 3, (gy + r) | 0);

    for (let y = minY; y <= maxY; y++) {
      const dy = y - gy;
      const row = y * w;
      for (let x = minX; x <= maxX; x++) {
        const dx = x - gx;
        const d2 = dx * dx + dy * dy;
        if (d2 < r2) {
          const falloff = 1 - d2 / r2;
          const idx = row + x;
          let v = prev[idx] + strength * falloff * falloff;
          if (v > 420) v = 420;
          else if (v < -420) v = -420;
          prev[idx] = v;
        }
      }
    }
  }

  function disturbFromClient(clientX, clientY, radius, strength, interpolate) {
    if (!active) return;
    const gx = (clientX / window.innerWidth) * w;
    const gy = (clientY / window.innerHeight) * h;

    if (interpolate && lastPointer) {
      const dx = gx - lastPointer.x;
      const dy = gy - lastPointer.y;
      const dist = Math.hypot(dx, dy);
      const steps = Math.min(18, Math.max(1, Math.ceil(dist / 2)));
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        disturb(lastPointer.x + dx * t, lastPointer.y + dy * t, radius, strength);
      }
    } else {
      disturb(gx, gy, radius, strength);
    }

    lastPointer = { x: gx, y: gy };
  }

  function stepPhysics() {
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const i = row + x;
        const nextVal =
          (prev[i - 1] + prev[i + 1] + prev[i - w] + prev[i + w]) * 0.5 - curr[i];
        curr[i] = nextVal * DAMPING;
      }
    }
    const temp = prev;
    prev = curr;
    curr = temp;
  }

  function render() {
    const out = imgData.data;
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const i = row + x;
        const dx = prev[i - 1] - prev[i + 1];
        const dy = prev[i - w] - prev[i + w];

        // شکست نور داخل آب
        let sx = (x + dx * 0.14) | 0;
        let sy = (y + dy * 0.14) | 0;
        if (sx < 0) sx = 0;
        else if (sx >= w) sx = w - 1;
        if (sy < 0) sy = 0;
        else if (sy >= h) sy = h - 1;

        const si = (sy * w + sx) * 4;

        // بازتاب نور روی قله و گودی موج‌ها
        const shade = (dx + dy) * 0.58;
        const glint = shade > 16 ? (shade - 16) * 1.25 : 0;

        const p = i * 4;
        out[p] = clampByte(basePixels[si] + shade * 0.85 + glint * 0.92);
        out[p + 1] = clampByte(basePixels[si + 1] + shade * 0.93 + glint * 0.98);
        out[p + 2] = clampByte(basePixels[si + 2] + shade * 1.08 + glint * 1.08);
        out[p + 3] = 255;
      }
    }
    ctx.putImageData(imgData, 0, 0);
  }

  function loop(now) {
    if (!active) return;
    const dt = Math.min(50, now - (lastFrameTime || now));
    lastFrameTime = now;
    accumulator += dt;
    ambientTimer += dt;

    // موج ملایم محیطی تا سطح آب همیشه زنده باشد
    if (ambientTimer > 1500) {
      ambientTimer = 0;
      const rx = 6 + Math.random() * (w - 12);
      const ry = 6 + Math.random() * (h - 12);
      disturb(rx, ry, 5, 42);
    }

    // تثبیت سرعت موج روی مانیتورهای ۶۰، ۱۲۰ و ۱۴۴ هرتز
    const STEP_MS = 16.67;
    let steps = 0;
    while (accumulator >= STEP_MS && steps < 2) {
      stepPhysics();
      accumulator -= STEP_MS;
      steps++;
    }

    render();
    rafId = requestAnimationFrame(loop);
  }

  function start() {
    if (active) return;
    if (!canvas) {
      canvas = document.createElement("canvas");
      canvas.id = "water-bg-canvas";
      document.body.prepend(canvas);
      ctx = canvas.getContext("2d", { alpha: false });
    }
    canvas.style.display = "block";
    active = true;
    lastFrameTime = performance.now();
    accumulator = 0;
    resize();

    // دو موج نرم اولیه هنگام ورود به صفحه
    disturb(w * 0.15, h * 0.25, 6, 75);
    disturb(w * 0.85, h * 0.75, 6, 75);

    rafId = requestAnimationFrame(loop);
  }

  function stop() {
    if (!active) return;
    active = false;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (canvas) canvas.style.display = "none";
  }

  function checkViewport() {
    if (window.innerWidth >= MIN_DESKTOP_WIDTH) {
      if (!active) start();
      else resize();
    } else {
      stop();
    }
  }

  // واکنش به موس (دسکتاپ و لپ‌تاپ)
  window.addEventListener(
    "mousemove",
    function (e) {
      disturbFromClient(e.clientX, e.clientY, 4, 85, true);
    },
    { passive: true }
  );

  window.addEventListener(
    "mousedown",
    function (e) {
      disturbFromClient(e.clientX, e.clientY, 7, 210, false);
    },
    { passive: true }
  );

  window.addEventListener("mouseleave", function () {
    lastPointer = null;
  });

  // واکنش به لمس و کشیدن انگشت در حالت دسکتاپ گوشی
  window.addEventListener(
    "touchstart",
    function (e) {
      if (!active || !e.touches.length) return;
      lastPointer = null;
      const t = e.touches[0];
      disturbFromClient(t.clientX, t.clientY, 7, 200, false);
    },
    { passive: true }
  );

  window.addEventListener(
    "touchmove",
    function (e) {
      if (!active || !e.touches.length) return;
      const t = e.touches[0];
      disturbFromClient(t.clientX, t.clientY, 5, 95, true);
    },
    { passive: true }
  );

  window.addEventListener("touchend", function () {
    lastPointer = null;
  });

  let resizeTimer = null;
  window.addEventListener("resize", function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(checkViewport, 150);
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", checkViewport);
  } else {
    checkViewport();
  }
})();
