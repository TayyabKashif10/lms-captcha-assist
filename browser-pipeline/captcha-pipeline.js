// Captcha pipeline for the browser: image -> 6 letter boxes -> character model -> text.
//
// splitCaptcha() is a single-image JavaScript port of split_gpu.split_batch (the code that made the
// model's training crops); test/parity.mjs checks it box-for-box against dataset-characters.
// The character model (model/character.onnx) runs in onnxruntime-web.
//
//   import * as ort from "./vendor/ort.wasm.bundle.min.mjs";
//   import { createCaptchaSolver, imageDataFromBlob } from "./captcha-pipeline.js";
//   const solver = await createCaptchaSolver({ ort, model: chrome.runtime.getURL("model/character.onnx") });
//   const { text } = await solver.solve(await imageDataFromBlob(blob));

export const ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
export const N = 6;
export const BOX_W = 40;
export const BOX_H = 80;

const DEFAULTS = {
  dark: 112, minPixels: 30, minDensity: 3.5, gap: 4, tol: 3.0, minAlpha: 0.12, edgeSteps: 2,
  objMin: 6, maxGap: 6, thick: 4, repairRounds: 2, underRatio: 0.5, guess: 0.3, kmax: 32,
  maxLetterCols: 80, crossCap: 12,
};
const WALK_DIRS = [[0, 1], [1, 0], [1, 1], [1, -1]];
const PERP_INDEX = [1, 0, 3, 2];
const OFFS = [];
for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (dy || dx) OFFS.push([dy, dx]);

const f32 = Math.fround;
const F32_MAX_ALPHA = f32(1.05);

/** round half to even, like torch.round */
function roundEven(x) {
  const r = Math.round(x);
  return (r - x === 0.5 && r % 2 !== 0) ? r - 1 : r;
}

/**
 * Split one captcha into N letter boxes.
 * pixels: Uint8Array / Uint8ClampedArray, row-major, `channels` bytes per pixel (4 for ImageData).
 * Returns { boxes: Uint8Array(N*80*40) (255 white, 0 black, ~179 grey = repaired guess), found }.
 */
export function splitCaptcha(pixels, width, height, channels = 4, options = {}) {
  const P = { ...DEFAULTS, ...options };
  const W = width, H = height, HW = W * H;
  if (H !== BOX_H) throw new Error(`expected a ${BOX_H}px high image, got ${H}`);

  // ------------------------------------------------ colour table (ids in ascending 0xRRGGBB order)
  const keys = new Int32Array(HW);
  for (let p = 0; p < HW; p++) {
    const o = p * channels;
    keys[p] = (pixels[o] << 16) | (pixels[o + 1] << 8) | pixels[o + 2];
  }
  const sorted = keys.slice().sort();
  const vals = [];
  for (let i = 0; i < HW; i++) if (i === 0 || sorted[i] !== sorted[i - 1]) vals.push(sorted[i]);
  const NC = vals.length;
  const idOf = new Map();
  vals.forEach((v, i) => idOf.set(v, i));
  const inv = new Int32Array(HW);
  const cnt = new Int32Array(NC);
  for (let p = 0; p < HW; p++) { const c = idOf.get(keys[p]); inv[p] = c; cnt[c]++; }
  const R = new Float64Array(NC), G = new Float64Array(NC), B = new Float64Array(NC);
  for (let c = 0; c < NC; c++) { R[c] = (vals[c] >> 16) & 255; G[c] = (vals[c] >> 8) & 255; B[c] = vals[c] & 255; }

  // ------------------------------------------------ letter colours and column groups
  let bg = 0;
  for (let c = 1; c < NC; c++) if (cnt[c] > cnt[bg]) bg = c;      // lowest id on ties
  const ncols = new Int32Array(NC);
  const lastCol = new Int32Array(NC).fill(-1);
  for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) {
    const c = inv[y * W + x];
    if (lastCol[c] !== x) { lastCol[c] = x; ncols[c]++; }
  }
  const mains = [];
  for (let c = 0; c < NC; c++) {
    const lum = f32(f32(f32(R[c] * f32(0.299)) + f32(G[c] * f32(0.587))) + f32(B[c] * f32(0.114)));
    if (!(cnt[c] >= P.minPixels && lum < P.dark && c !== bg)) continue;
    const density = f32(cnt[c] / Math.max(ncols[c], 1));
    if (density >= P.minDensity || (ncols[c] <= P.maxLetterCols && density >= 2.5)) mains.push(c);
  }
  mains.sort((a, b) => cnt[b] - cnt[a] || a - b);
  const cid = mains.slice(0, P.kmax);
  const K = cid.length;
  const famOf = new Int32Array(NC).fill(-1);
  cid.forEach((c, k) => { famOf[c] = k; });
  const hist = new Int32Array(Math.max(K, 1) * W);
  for (let p = 0; p < HW; p++) { const k = famOf[inv[p]]; if (k >= 0) hist[k * W + (p % W)]++; }

  let groups = [];
  for (let k = 0; k < K; k++) {
    let start = -1, prev = -1, px = 0;
    const flush = () => { if (start >= 0 && px >= Math.floor(P.minPixels / 2)) groups.push({ k, x0: start, x1: prev + 1, px, c: (start + prev + 1) / 2 }); };
    for (let x = 0; x < W; x++) {
      const h = hist[k * W + x];
      if (!h) continue;
      if (start >= 0 && x - prev > P.gap) { flush(); start = -1; }
      if (start < 0) { start = x; px = 0; }
      px += h; prev = x;
    }
    flush();
  }
  groups.sort((a, b) => a.c - b.c);
  let merged = [];
  for (const g of groups) {
    const p = merged[merged.length - 1];
    if (p && p.k === g.k) {
      p.x0 = Math.min(p.x0, g.x0); p.x1 = Math.max(p.x1, g.x1); p.px += g.px; p.c = (p.x0 + p.x1) / 2;
    } else merged.push({ ...g });
  }
  if (merged.length > N) merged = merged.slice().sort((a, b) => b.px - a.px).slice(0, N).sort((a, b) => a.c - b.c);
  const found = merged.length;
  const letters = merged.map((g) => ({ main: cid[g.k], x0: g.x0, x1: g.x1 }));

  // ------------------------------------------------ per-letter masks (full image size per letter)
  const bgPix = new Uint8Array(HW), isObj = new Uint8Array(HW);
  for (let p = 0; p < HW; p++) { bgPix[p] = inv[p] === bg ? 1 : 0; isObj[p] = cnt[inv[p]] >= P.objMin && !bgPix[p] ? 1 : 0; }
  const solid = letters.map(({ main, x0, x1 }) => {
    const m = new Uint8Array(HW);
    for (let p = 0; p < HW; p++) { const x = p % W; if (inv[p] === main && x >= x0 && x < x1) m[p] = 1; }
    return m;
  });
  const anySolid = new Uint8Array(HW);
  for (const s of solid) for (let p = 0; p < HW; p++) anySolid[p] |= s[p];
  const free = new Uint8Array(HW);
  for (let p = 0; p < HW; p++) free[p] = !isObj[p] && !anySolid[p] && !bgPix[p] ? 1 : 0;
  const pr = (p) => pixels[p * channels], pg = (p) => pixels[p * channels + 1], pb = (p) => pixels[p * channels + 2];

  // ------------------------------------------------ 3. anti-aliased edges grown from the solids
  const cov = [], under = [];
  letters.forEach(({ main }, j) => {
    const cv = new Float32Array(HW), un = new Int32Array(HW).fill(-1), have = solid[j].slice();
    for (let p = 0; p < HW; p++) if (solid[j][p]) cv[p] = 1;
    const Lr = R[main], Lg = G[main], Lb = B[main];
    const nU = OFFS.length + 1;
    const Ur = new Float64Array(nU), Ug = new Float64Array(nU), Ub = new Float64Array(nU), UI = new Int32Array(nU);
    const resA = new Float64Array(nU), aA = new Float64Array(nU);
    for (let step = 0; step < P.edgeSteps; step++) {
      const updates = [];
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const p = y * W + x;
        if (have[p] || !free[p]) continue;
        let near = false;
        for (let dy = -1; dy <= 1 && !near; dy++) for (let dx = -1; dx <= 1; dx++) {
          const yy = y + dy, xx = x + dx;
          if (yy >= 0 && yy < H && xx >= 0 && xx < W && have[yy * W + xx]) { near = true; break; }
        }
        if (!near) continue;
        Ur[0] = R[bg]; Ug[0] = G[bg]; Ub[0] = B[bg]; UI[0] = bg;
        for (let o = 0; o < OFFS.length; o++) {
          const ny = y + OFFS[o][0], nx = x + OFFS[o][1];
          if (ny >= 0 && ny < H && nx >= 0 && nx < W && isObj[ny * W + nx]) {
            const q = ny * W + nx;
            Ur[o + 1] = pr(q); Ug[o + 1] = pg(q); Ub[o + 1] = pb(q); UI[o + 1] = inv[q];
          } else { Ur[o + 1] = R[bg]; Ug[o + 1] = G[bg]; Ub[o + 1] = B[bg]; UI[o + 1] = bg; }
        }
        // float32 arithmetic and float32 thresholds, as torch does it (integer parts are exact)
        const qr = pr(p), qg = pg(p), qb = pb(p);
        let bi = 0;
        for (let i = 0; i < nU; i++) {
          const dr = Lr - Ur[i], dg = Lg - Ug[i], db = Lb - Ub[i];
          const dd = dr * dr + dg * dg + db * db;
          const a = f32(((qr - Ur[i]) * dr + (qg - Ug[i]) * dg + (qb - Ub[i]) * db) / Math.max(dd, 1e-6));
          const er = f32(qr - Ur[i] - f32(a * dr)), eg = f32(qg - Ug[i] - f32(a * dg)), eb = f32(qb - Ub[i] - f32(a * db));
          let res = f32(Math.sqrt(f32(f32(f32(er * er) + f32(eg * eg)) + f32(eb * eb))));
          if (dd < 900 || a < 0 || a > F32_MAX_ALPHA) res = Infinity;
          resA[i] = res; aA[i] = a;
          if (res < resA[bi]) bi = i;
        }
        if (resA[0] <= P.tol) bi = 0;
        const ab = Math.min(Math.max(aA[bi], 0), 1);
        if (resA[bi] <= P.tol && ab >= f32(P.minAlpha)) updates.push(p, ab, UI[bi]);
      }
      if (!updates.length) break;
      for (let u = 0; u < updates.length; u += 3) { const p = updates[u]; cv[p] = updates[u + 1]; un[p] = updates[u + 2]; have[p] = 1; }
    }
    cov.push(cv); under.push(un);
  });

  // noise lying UNDER each letter: blended into its edges more than touching its solid pixels
  const beneath = letters.map((_, j) => {
    const bc = new Int32Array(NC), tc = new Int32Array(NC), s = solid[j];
    for (let p = 0; p < HW; p++) {
      if (under[j][p] >= 0) bc[under[j][p]]++;
      if (s[p] || !isObj[p]) continue;
      const y = (p / W) | 0, x = p % W;
      if ((y > 0 && s[p - W]) || (y < H - 1 && s[p + W]) || (x > 0 && s[p - 1]) || (x < W - 1 && s[p + 1])) tc[inv[p]]++;
    }
    const tab = new Uint8Array(NC);
    for (let c = 0; c < NC; c++) tab[c] = bc[c] >= 1 && bc[c] >= P.underRatio * tc[c] ? 1 : 0;
    const m = new Uint8Array(HW);
    for (let p = 0; p < HW; p++) m[p] = tab[inv[p]];
    return m;
  });

  // edge pixels claimed by two letters go to the higher coverage (ties: lower letter index)
  for (let p = 0; p < HW; p++) {
    let best = -1;
    for (let j = 0; j < found; j++) if (cov[j][p] > 0 && (best < 0 || cov[j][p] > cov[best][p])) best = j;
    for (let j = 0; j < found; j++) if (j !== best) cov[j][p] = 0;
  }

  // ------------------------------------------------ 4. occlusion repair; repaired pixels are guesses
  const thin = crossingMasks(inv, W, H, P.thick, P.crossCap);
  const guessed = letters.map(() => new Uint8Array(HW));
  for (let round = 0; round < P.repairRounds; round++) {
    const strong = cov.map((cv) => { const m = new Uint8Array(HW); for (let p = 0; p < HW; p++) m[p] = cv[p] >= 0.5 ? 1 : 0; return m; });
    const strongN = new Uint8Array(HW);
    for (const s of strong) for (let p = 0; p < HW; p++) strongN[p] += s[p];
    const fills = letters.map((_, j) => {
      const pass = new Uint8Array(HW);
      for (let p = 0; p < HW; p++) pass[p] = !bgPix[p] && !strong[j][p] && strongN[p] - strong[j][p] === 0 && !beneath[j][p] ? 1 : 0;
      return bridgeFill(strong[j], pass, thin, W, H, P.maxGap);
    });
    const fillN = new Uint8Array(HW);
    for (const f of fills) for (let p = 0; p < HW; p++) fillN[p] += f[p];
    let any = false;
    fills.forEach((f, j) => {
      for (let p = 0; p < HW; p++) if (f[p] && fillN[p] === 1) { cov[j][p] = 1; guessed[j][p] = 1; any = true; }
    });
    if (!any) break;
  }
  letters.forEach((_, j) => { for (let p = 0; p < HW; p++) if (guessed[j][p]) cov[j][p] = P.guess; });

  // ------------------------------------------------ 5. fixed boxes: original rows, centred horizontally
  const BOX = BOX_W * BOX_H;
  const boxes = new Uint8Array(N * BOX).fill(255);
  letters.forEach((_, j) => {
    const ink = new Float64Array(HW);
    for (let p = 0; p < HW; p++) ink[p] = roundEven(f32(255 * cov[j][p]));
    let x0 = -1, x1 = -1;
    for (let x = 0; x < W; x++) {
      let on = false;
      for (let y = 0; y < H; y++) if (ink[y * W + x] > 0) { on = true; break; }
      if (on) { if (x0 < 0) x0 = x; x1 = x + 1; }
    }
    if (x0 < 0) return;                                             // nothing left: white box
    const width = x1 - x0, out = boxes.subarray(j * BOX, (j + 1) * BOX);
    if (width <= BOX_W) {
      const off = Math.floor((BOX_W - width) / 2);
      for (let y = 0; y < BOX_H; y++) for (let i = 0; i < BOX_W; i++) {
        const src = x0 + i - off;
        if (src >= x0 && src < x1) out[y * BOX_W + i] = 255 - Math.min(255, ink[y * W + src]);
      }
      return;
    }
    // rare: letter wider than the box -> crop to its rows, PIL LANCZOS resize, paste on black
    let y0 = -1, y1 = -1;
    for (let y = 0; y < H; y++) {
      let on = false;
      for (let x = x0; x < x1; x++) if (ink[y * W + x] > 0) { on = true; break; }
      if (on) { if (y0 < 0) y0 = y; y1 = y + 1; }
    }
    const cw = width, ch = y1 - y0, crop = new Uint8Array(cw * ch);
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) crop[y * cw + x] = ink[(y0 + y) * W + x0 + x];
    const s = Math.min(BOX_W / cw, BOX_H / ch);
    const rw = Math.max(1, Math.trunc(cw * s)), rh = Math.max(1, Math.trunc(ch * s));
    const im = pilResizeLanczos(crop, cw, ch, rw, rh);
    const top = Math.min(Math.max(0, y0), BOX_H - rh), left = Math.floor((BOX_W - rw) / 2);
    for (let p = 0; p < BOX; p++) out[p] = 255;                     // tile is black (0 ink) -> white
    for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) out[(top + y) * BOX_W + left + x] = 255 - im[y * rw + x];
  });
  return { boxes, found };
}

/** Per walk direction: pixel lies on a run of its colour at most `thick` long (and the run is not a line). */
function crossingMasks(inv, W, H, thick, cap) {
  const HW = W * H;
  const runs = WALK_DIRS.map(([dy, dx]) => {
    const run = new Int32Array(HW).fill(1);
    for (const [sy, sx] of [[dy, dx], [-dy, -dx]]) {
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const c = inv[y * W + x];
        let n = 0, yy = y, xx = x;
        while (n < cap) {
          yy += sy; xx += sx;
          if (yy < 0 || yy >= H || xx < 0 || xx >= W || inv[yy * W + xx] !== c) break;
          n++;
        }
        run[y * W + x] += n;
      }
    }
    return run;
  });
  const thin = WALK_DIRS.map(() => new Uint8Array(HW));
  for (let p = 0; p < HW; p++) {
    let longest = 0;
    for (let i = 1; i < 4; i++) if (runs[i][p] > runs[longest][p]) longest = i;
    const isLine = runs[longest][p] > thick;
    for (let i = 0; i < 4; i++) thin[i][p] = runs[i][p] <= thick && (!isLine || longest === PERP_INDEX[i]) ? 1 : 0;
  }
  return thin;
}

/** Fill passable pixels that see the letter on both sides along one direction within maxGap steps. */
function bridgeFill(letter, passable, thin, W, H, maxGap) {
  const HW = W * H, fill = new Uint8Array(HW);
  WALK_DIRS.forEach(([dy, dx], i) => {
    const pd = new Uint8Array(HW);
    for (let p = 0; p < HW; p++) pd[p] = passable[p] & thin[i][p];
    const reach = (y, x, sy, sx) => {
      for (let k = 1; k <= maxGap; k++) {
        const yy = y + k * sy, xx = x + k * sx;
        if (yy < 0 || yy >= H || xx < 0 || xx >= W) return false;
        const q = yy * W + xx;
        if (letter[q]) return true;
        if (!pd[q]) return false;
      }
      return false;
    };
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const p = y * W + x;
      if (pd[p] && !fill[p] && reach(y, x, dy, dx) && reach(y, x, -dy, -dx)) fill[p] = 1;
    }
  });
  return fill;
}

// ------------------------------------------------ Pillow's Image.resize(..., LANCZOS) for mode "L"
const PRECISION_BITS = 32 - 8 - 2;

function lanczos(x) {
  const sinc = (v) => { if (v === 0) return 1; v *= Math.PI; return Math.sin(v) / v; };
  return (x >= -3 && x < 3) ? sinc(x) * sinc(x / 3) : 0;
}

function resampleCoeffs(inSize, outSize) {
  const scale = inSize / outSize, filterscale = Math.max(scale, 1);
  const support = 3 * filterscale, ksize = Math.ceil(support) * 2 + 1;
  const kk = new Int32Array(outSize * ksize), bounds = new Int32Array(outSize * 2);
  const k = new Float64Array(ksize);
  for (let xx = 0; xx < outSize; xx++) {
    const center = (xx + 0.5) * scale, ss = 1 / filterscale;
    let xmin = Math.trunc(center - support + 0.5); if (xmin < 0) xmin = 0;
    let xmax = Math.trunc(center + support + 0.5); if (xmax > inSize) xmax = inSize;
    xmax -= xmin;
    let ww = 0;
    k.fill(0);
    for (let x = 0; x < xmax; x++) { const w = lanczos((x + xmin - center + 0.5) * ss); k[x] = w; ww += w; }
    for (let x = 0; x < xmax; x++) if (ww !== 0) k[x] /= ww;
    for (let x = 0; x < ksize; x++) {
      const v = k[x] * (1 << PRECISION_BITS);
      kk[xx * ksize + x] = k[x] < 0 ? Math.trunc(-0.5 + v) : Math.trunc(0.5 + v);
    }
    bounds[xx * 2] = xmin; bounds[xx * 2 + 1] = xmax;
  }
  return { kk, bounds, ksize };
}

function clip8(v) {
  if (v >= (1 << PRECISION_BITS) * 256) return 255;
  if (v <= 0) return 0;
  return Math.floor(v / (1 << PRECISION_BITS));
}

function pilResizeLanczos(src, w, h, ow, oh) {
  let cur = src, cw = w;
  if (ow !== w) {                                                   // horizontal pass first
    const { kk, bounds, ksize } = resampleCoeffs(w, ow), out = new Uint8Array(ow * h);
    for (let y = 0; y < h; y++) for (let xx = 0; xx < ow; xx++) {
      let ss = 1 << (PRECISION_BITS - 1);
      const xmin = bounds[xx * 2], xmax = bounds[xx * 2 + 1];
      for (let x = 0; x < xmax; x++) ss += cur[y * w + x + xmin] * kk[xx * ksize + x];
      out[y * ow + xx] = clip8(ss);
    }
    cur = out; cw = ow;
  }
  if (oh !== h) {
    const { kk, bounds, ksize } = resampleCoeffs(h, oh), out = new Uint8Array(cw * oh);
    for (let yy = 0; yy < oh; yy++) for (let x = 0; x < cw; x++) {
      let ss = 1 << (PRECISION_BITS - 1);
      const ymin = bounds[yy * 2], ymax = bounds[yy * 2 + 1];
      for (let y = 0; y < ymax; y++) ss += cur[(y + ymin) * cw + x] * kk[yy * ksize + y];
      out[yy * cw + x] = clip8(ss);
    }
    cur = out;
  }
  return cur;
}

export const __test = { pilResizeLanczos };

// ------------------------------------------------ model + whole pipeline

/**
 * ort: the onnxruntime-web module (import * as ort from "./vendor/ort.wasm.bundle.min.mjs").
 * model: URL string or Uint8Array of model/character.onnx.
 */
export async function createCaptchaSolver({ ort, model, sessionOptions = {} }) {
  const session = await ort.InferenceSession.create(model, { executionProviders: ["wasm"], ...sessionOptions });
  return {
    session,
    /** imageData: ImageData-like {data (RGBA), width, height}. */
    async solve(imageData) {
      const { boxes, found } = splitCaptcha(imageData.data, imageData.width, imageData.height, 4);
      return classifyBoxes(ort, session, boxes, found);
    },
  };
}

export async function classifyBoxes(ort, session, boxes, found) {
  const input = new ort.Tensor("uint8", boxes, [N, 1, BOX_H, BOX_W]);
  const { logits } = await session.run({ pixels: input });
  const L = logits.data, C = ALPHABET.length;
  const chars = [], confidences = [];
  for (let i = 0; i < found; i++) {
    let best = 0, max = -Infinity;
    for (let c = 0; c < C; c++) if (L[i * C + c] > max) { max = L[i * C + c]; best = c; }
    let sum = 0;
    for (let c = 0; c < C; c++) sum += Math.exp(L[i * C + c] - max);
    chars.push(ALPHABET[best]);
    confidences.push(1 / sum);
  }
  return { text: chars.join(""), chars, confidences, found, complete: found === N };
}

/**
 * Decode an image Blob to exact pixel values. The splitter keys on exact RGB colours, so colour
 * management and alpha premultiplication must be off. Works in pages, offscreen documents and
 * service workers (OffscreenCanvas).
 */
export async function imageDataFromBlob(blob) {
  const bmp = await createImageBitmap(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  const canvas = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}
