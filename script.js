const TEXT = "Te amo Kykey";

// Pixel-art parameters:
// - Canvas is rendered at a low "art" resolution.
// - CSS scales it up, and `image-rendering: pixelated` keeps edges crisp.
const CSS_PIXEL_SCALE = 4; // how many CSS px per art pixel
const ROCKET_DURATION_SEC = 5;
const BOOM_AFTER_SEC = 0.25;
const LETTERS_TRAVEL_SEC = 0.85;
const LETTER_CHAR_DELAY_SEC = 0.055;
const FONT_SCALE = 2; // art pixels per font pixel

const FONT_W = 5;
const FONT_H = 7;
const CHAR_SPACING = 6; // art pixels between characters
const SPACE_W = 11; // art pixels (for a space char)

// 5x7 bitmap font (1 = pixel on).
// Includes only the characters used in: "Te amo Kykey"
const BITMAP = {
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  K: ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
  e: ["01111", "10000", "10000", "11110", "10000", "10001", "01110"],
  a: ["00000", "01110", "10001", "10001", "11111", "10001", "10001"],
  m: ["00000", "10101", "10101", "11111", "10101", "10101", "10101"],
  o: ["00000", "01110", "10001", "10001", "10001", "10001", "01110"],
  k: ["00000", "10001", "10010", "11100", "10010", "10001", "10001"],
  y: ["00000", "10001", "10001", "01010", "00100", "00100", "00100"],
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
};

function clamp01(x) {
  return Math.max(0, Math.min(1, x));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3);
}

function easeOutQuint(t) {
  return 1 - Math.pow(1 - t, 5);
}

function mulberry32(seed) {
  let t = seed >>> 0;
  return function () {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

let canvas;
let ctx;
let artW = 0;
let artH = 0;

let bgCanvas;
let bgCtx;

let sceneStartMs = performance.now();
let boomStarted = false;
let boomParticles = [];
let explosionAt = { x: 0, y: 0 };

let rocketX = 0;
let rocketY0 = 0;
let rocketY1 = 0;

let clouds = [];

let fontLayout = null;

function charWidth(ch) {
  if (ch === " ") return SPACE_W;
  return FONT_W;
}

function measureTextLayout(text) {
  let w = 0;
  for (const ch of text) w += charWidth(ch) + (ch === " " ? 0 : CHAR_SPACING);
  // Total height: FONT_H at FONT_SCALE
  return w;
}

function buildFontLayout(text) {
  const totalW = measureTextLayout(text);
  const centerX = Math.floor(artW / 2);
  const destYTop = Math.floor(artH * 0.52 - (FONT_H * FONT_SCALE) / 2);
  const startX = centerX - Math.floor(totalW / 2);

  let x = startX;
  const chars = [];
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const w = charWidth(ch);
    chars.push({
      i,
      ch,
      xTopLeft: x,
      yTopLeft: destYTop,
      w,
    });
    x += w + (ch === " " ? 0 : CHAR_SPACING);
  }
  return chars;
}

function drawPixel(x, y, color) {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, 1, 1);
}

function drawBlock(x, y, w, h, color) {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);
}

function drawCloudBlob(cx, cy, r, colorMain, colorEdge) {
  const r2 = r * r;
  for (let dy = -r; dy <= r; dy += 1) {
    for (let dx = -r; dx <= r; dx += 1) {
      const d2 = dx * dx + dy * dy;
      if (d2 <= r2) {
        // Pixel-ish "edge" shading to avoid smooth look.
        const edge = d2 > r2 * 0.74;
        const xx = cx + dx;
        const yy = cy + dy;
        if (xx < 0 || yy < 0 || xx >= artW || yy >= artH) continue;
        drawPixel(xx, yy, edge ? colorEdge : colorMain);
      }
    }
  }
}

function drawCloud(cloud, t) {
  // clouds drift slightly; quantize to integers for crisp pixels
  const x = Math.floor(cloud.baseX + t * cloud.speed) % (artW + cloud.wrapPad);
  const cx = x - cloud.wrapPad / 2;
  const cy = Math.floor(cloud.baseY + Math.sin(t * cloud.wobbleSpeed + cloud.phase) * cloud.wobbleAmp);

  // Compose cloud from multiple blobs.
  drawCloudBlob(cx, cy, cloud.r1, cloud.cMain, cloud.cEdge);
  drawCloudBlob(cx - cloud.r1 * 0.55, cy + 1, cloud.r2, cloud.cMain, cloud.cEdge);
  drawCloudBlob(cx + cloud.r1 * 0.55, cy + 1, cloud.r2, cloud.cMain, cloud.cEdge);
}

function buildBackground() {
  bgCanvas = document.createElement("canvas");
  bgCanvas.width = artW;
  bgCanvas.height = artH;
  bgCtx = bgCanvas.getContext("2d");
  bgCtx.imageSmoothingEnabled = false;

  const top = { r: 255, g: 180, b: 210 }; // lighter pink
  const bottom = { r: 255, g: 127, b: 179 }; // base pink

  for (let y = 0; y < artH; y += 1) {
    const tt = y / Math.max(1, artH - 1);
    const r = Math.round(lerp(top.r, bottom.r, tt));
    const g = Math.round(lerp(top.g, bottom.g, tt));
    const b = Math.round(lerp(top.b, bottom.b, tt));
    const base = `rgb(${r},${g},${b})`;
    bgCtx.fillStyle = base;
    bgCtx.fillRect(0, y, artW, 1);

    // Simple dithering noise (keeps it pixel-y and less "smooth gradient").
    if (y % 3 === 0) {
      for (let x = 0; x < artW; x += 5) {
        if ((x + y) % 10 === 0) bgCtx.fillRect(x, y, 1, 1);
      }
    }
  }
}

function drawRocket(xCenter, yBottom, flameLevel) {
  // Rocket size in art pixels.
  const w = 7;
  const bodyH = 11; // from yBottom-11..yBottom-1
  const topConeH = 5; // additional cone above body
  const totalH = topConeH + bodyH;

  const left = xCenter - Math.floor(w / 2);

  // Color palette
  const body = "#F5F5F5";
  const body2 = "#E7E7E7";
  const window = "#1B6FFF";
  const window2 = "#9EE7FF";
  const fin = "#FF4D88";
  const outline = "#D7D7D7";

  // Main body + cone.
  for (let dy = 0; dy < totalH; dy += 1) {
    const y = yBottom - dy;

    if (dy < topConeH) {
      // Cone narrows at the very top.
      const half = 1 + Math.floor((dy / Math.max(1, topConeH - 1)) * 2.6); // 1..3
      const fillW = 2 * half + 1;
      const lx = xCenter - half;
      const rx = xCenter + half;
      for (let xx = lx; xx <= rx; xx += 1) {
        const edge = xx === lx || xx === rx;
        drawPixel(xx, y, edge ? outline : dy < topConeH - 2 ? body2 : body);
      }
    } else {
      // Cylinder-ish body
      const half = 3;
      const lx = xCenter - half;
      const rx = xCenter + half;
      for (let xx = lx; xx <= rx; xx += 1) {
        const edge = xx === lx || xx === rx;
        const col = edge ? outline : dy > topConeH + 7 ? body2 : body;
        drawPixel(xx, y, col);
      }
    }
  }

  // Window (2x2) around the upper-middle of the body.
  const windowTop = yBottom - (topConeH + 4);
  drawBlock(xCenter - 1, windowTop, 2, 2, window);
  drawBlock(xCenter - 1, windowTop, 1, 1, window2);

  // Fins at bottom sides
  const finY = yBottom - 1;
  drawBlock(xCenter - 4, finY - 2, 2, 3, fin);
  drawBlock(xCenter + 2, finY - 2, 2, 3, fin);

  // Flame (under the rocket)
  if (flameLevel > 0) {
    const flameLen = Math.floor(3 + flameLevel * 4);
    const flameTopY = yBottom + 1;
    for (let i = 0; i < flameLen; i += 1) {
      const yy = flameTopY + i;
      const width = Math.max(1, 3 - Math.floor(i / 2));
      const lx = xCenter - Math.floor(width / 2);
      const rx = xCenter + Math.floor(width / 2);
      for (let xx = lx; xx <= rx; xx += 1) {
        const col = i < 2 ? "#FFF1A6" : i < 5 ? "#FF7B00" : "#FF2D55";
        drawPixel(xx, yy, col);
      }
    }
  }
}

function initBoom(x, y) {
  boomParticles = [];
  explosionAt = { x, y };

  const rand01 = mulberry32((x + 1) * 99991 + (y + 3) * 7919);
  const count = Math.max(36, Math.floor((artW * artH) / 6000));
  const palette = ["#FFFFFF", "#FFD1E3", "#FFF1A6", "#FF7B00"];

  for (let i = 0; i < count; i += 1) {
    const a = rand01() * Math.PI * 2;
    const speed = 1.3 + rand01() * 3.4;
    const vx = Math.cos(a) * speed;
    const vy = Math.sin(a) * speed - (0.8 + rand01() * 1.8);
    const life = 0.55 + rand01() * 0.65;
    const color = palette[Math.floor(rand01() * palette.length)];
    boomParticles.push({
      x,
      y,
      vx,
      vy,
      age: 0,
      life,
      color,
      size: rand01() < 0.25 ? 2 : 1,
      spin: (rand01() - 0.5) * 1.6,
    });
  }
}

function updateAndDrawBoom(dtSec) {
  const grav = 0.20;
  for (const p of boomParticles) {
    p.age += dtSec;
    if (p.age >= p.life) continue;

    p.vy += grav * (0.6 + p.size * 0.2);
    p.x += p.vx * dtSec * 4;
    p.y += p.vy * dtSec * 4;

    const alpha = 1 - p.age / p.life;
    ctx.globalAlpha = alpha;
    const xx = Math.round(p.x);
    const yy = Math.round(p.y);
    const sz = p.size;
    drawBlock(xx, yy, sz, sz, p.color);
    ctx.globalAlpha = 1;
  }
}

function drawChar(ch, xTopLeft, yTopLeft) {
  const pattern = BITMAP[ch] ?? BITMAP[" "];
  const color = "#111111";
  for (let ry = 0; ry < FONT_H; ry += 1) {
    for (let rx = 0; rx < FONT_W; rx += 1) {
      if (pattern[ry]?.[rx] === "1") {
        ctx.fillStyle = color;
        ctx.fillRect(
          xTopLeft + rx * FONT_SCALE,
          yTopLeft + ry * FONT_SCALE,
          FONT_SCALE,
          FONT_SCALE,
        );
      }
    }
  }
}

function drawLetters(tSec, rocketAt) {
  if (!fontLayout) return;
  const lettersStart = ROCKET_DURATION_SEC + BOOM_AFTER_SEC;
  if (tSec < lettersStart) return;

  const ex = rocketAt.x;
  const ey = rocketAt.y;

  for (const item of fontLayout) {
    const local = tSec - lettersStart - item.i * LETTER_CHAR_DELAY_SEC;
    if (local < 0) continue;

    const p = clamp01(local / LETTERS_TRAVEL_SEC);
    const e = easeOutQuint(p);
    const alpha = Math.min(1, local / 0.18);
    if (alpha <= 0) continue;

    // If it's a space, skip drawing but keep motion timing.
    if (item.ch === " ") continue;

    // Deterministic jitter per char.
    const rng = mulberry32(12345 + item.i * 999);
    const jx = Math.round((rng() - 0.5) * 10) * (1 - e);
    const jy = Math.round((rng() - 0.5) * 8) * (1 - e);

    const x = item.xTopLeft + (1 - e) * (ex - item.xTopLeft) + jx;
    const y = item.yTopLeft + (1 - e) * (ey - item.yTopLeft) + jy;

    ctx.globalAlpha = alpha * (0.85 + 0.15 * e);
    drawChar(item.ch, Math.round(x), Math.round(y));
    ctx.globalAlpha = 1;
  }
}

function drawFrame(nowMs) {
  const tSec = (nowMs - sceneStartMs) / 1000;
  ctx.clearRect(0, 0, artW, artH);

  // Background + clouds
  ctx.drawImage(bgCanvas, 0, 0);
  const cloudTime = tSec * 0.85;
  for (const c of clouds) drawCloud(c, cloudTime);

  // Rocket ascent
  const xCenter = rocketX;
  const yRocket = lerp(rocketY0, rocketY1, easeOutCubic(clamp01(tSec / ROCKET_DURATION_SEC)));
  const flameLevel = tSec < ROCKET_DURATION_SEC ? Math.abs(Math.sin(tSec * 20)) : 0;
  if (tSec <= ROCKET_DURATION_SEC) {
    drawRocket(xCenter, Math.round(yRocket), flameLevel);
  }

  // Boom
  if (!boomStarted && tSec >= ROCKET_DURATION_SEC) {
    boomStarted = true;
    initBoom(xCenter, Math.round(yRocket) - 1);
  }
  if (boomStarted && tSec >= ROCKET_DURATION_SEC) {
    const dtSec = Math.min(0.05, (nowMs - lastNowMs) / 1000);
    updateAndDrawBoom(dtSec);
  }

  // Letters (centered)
  drawLetters(tSec, explosionAt);

  lastNowMs = nowMs;
  requestAnimationFrame(drawFrame);
}

let lastNowMs = performance.now();

function initScene() {
  rocketX = Math.floor(artW / 2);
  rocketY0 = Math.floor(artH * 0.88);
  rocketY1 = Math.floor(artH * 0.34);

  // Clouds (pixel blobs)
  clouds = [
    {
      baseX: artW * 0.12,
      baseY: artH * 0.62,
      r1: Math.max(6, Math.floor(artW * 0.08)),
      r2: Math.max(4, Math.floor(artW * 0.06)),
      cMain: "#FFFFFF",
      cEdge: "#EDEDED",
      speed: 6.5,
      wobbleSpeed: 0.9,
      wobbleAmp: 1.8,
      phase: 1.3,
      wrapPad: 40,
    },
    {
      baseX: artW * 0.62,
      baseY: artH * 0.72,
      r1: Math.max(7, Math.floor(artW * 0.09)),
      r2: Math.max(5, Math.floor(artW * 0.07)),
      cMain: "#FFFFFF",
      cEdge: "#F1F1F1",
      speed: 4.2,
      wobbleSpeed: 0.7,
      wobbleAmp: 1.4,
      phase: 2.2,
      wrapPad: 50,
    },
    {
      baseX: artW * 0.22,
      baseY: artH * 0.42,
      r1: Math.max(5, Math.floor(artW * 0.065)),
      r2: Math.max(3, Math.floor(artW * 0.05)),
      cMain: "#FFFFFF",
      cEdge: "#EDEDED",
      speed: 2.8,
      wobbleSpeed: 0.55,
      wobbleAmp: 1.0,
      phase: 0.7,
      wrapPad: 60,
    },
  ];

  boomStarted = false;
  boomParticles = [];
  explosionAt = { x: rocketX, y: Math.round(rocketY1) };
  fontLayout = buildFontLayout(TEXT);
}

function resize() {
  canvas = document.getElementById("pixelCanvas");
  ctx = canvas.getContext("2d", { alpha: false });
  ctx.imageSmoothingEnabled = false;

  const cssW = window.innerWidth;
  const cssH = window.innerHeight;
  artW = Math.max(220, Math.floor(cssW / CSS_PIXEL_SCALE));
  artH = Math.max(140, Math.floor(cssH / CSS_PIXEL_SCALE));

  canvas.width = artW;
  canvas.height = artH;

  // Keep CSS size in sync with the viewport.
  canvas.style.width = `${cssW}px`;
  canvas.style.height = `${cssH}px`;

  buildBackground();
  initScene();
}

function start() {
  sceneStartMs = performance.now();
  lastNowMs = sceneStartMs;
  requestAnimationFrame(drawFrame);
}

window.addEventListener("resize", () => {
  resize();
  sceneStartMs = performance.now();
  boomStarted = false;
});

window.addEventListener("DOMContentLoaded", () => {
  resize();
  start();
});

