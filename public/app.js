const uploadInput = document.querySelector('#swatchUpload');
const refreshBtn = document.querySelector('#refreshBtn');
const statusText = document.querySelector('#statusText');
const resultsContainer = document.querySelector('#results');
const resultPanel = document.querySelector('#resultPanel');
const uploadColorText = document.querySelector('#uploadColorText');
const focusTool = document.querySelector('#focusTool');
const focusCanvas = document.querySelector('#focusCanvas');
const clearSelectionBtn = document.querySelector('#clearSelectionBtn');
const matchBtn = document.querySelector('#matchBtn');

let swatches = [];
let swatchesWithRgb = [];
let uploadedImage = null;
let drawSelection = null;
let committedSelection = null;
let isDragging = false;
let dragStart = null;

const maxPaletteConcurrency = 6;
const previewMaxWidth = 820;
const previewMaxHeight = 420;

function componentToHex(v) {
  return v.toString(16).padStart(2, '0');
}

function rgbToHex(rgb) {
  return `#${componentToHex(rgb.r)}${componentToHex(rgb.g)}${componentToHex(rgb.b)}`;
}

function hexToRgb(hex) {
  if (!hex) return null;
  const clean = hex.replace('#', '').trim();
  if (!/^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$/.test(clean)) return null;

  if (clean.length === 3) {
    return {
      r: parseInt(clean[0] + clean[0], 16),
      g: parseInt(clean[1] + clean[1], 16),
      b: parseInt(clean[2] + clean[2], 16)
    };
  }

  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16)
  };
}

function srgbToLinear(v) {
  const n = v / 255;
  if (n <= 0.04045) return n / 12.92;
  return ((n + 0.055) / 1.055) ** 2.4;
}

function rgbToLab({ r, g, b }) {
  const rl = srgbToLinear(r);
  const gl = srgbToLinear(g);
  const bl = srgbToLinear(b);

  const x = (rl * 0.4124 + gl * 0.3576 + bl * 0.1805) / 0.95047;
  const y = (rl * 0.2126 + gl * 0.7152 + bl * 0.0722) / 1.0;
  const z = (rl * 0.0193 + gl * 0.1192 + bl * 0.9505) / 1.08883;

  const f = (t) => (t > 0.008856 ? t ** (1 / 3) : 7.787 * t + 16 / 116);

  const fx = f(x);
  const fy = f(y);
  const fz = f(z);

  return {
    l: 116 * fy - 16,
    a: 500 * (fx - fy),
    b: 200 * (fy - fz)
  };
}

function deltaE76(lab1, lab2) {
  return Math.sqrt((lab1.l - lab2.l) ** 2 + (lab1.a - lab2.a) ** 2 + (lab1.b - lab2.b) ** 2);
}

function getImageAverageRgbFromRegion(ctx, width, height, region) {
  const x = Math.max(0, Math.floor(region ? region.x : 0));
  const y = Math.max(0, Math.floor(region ? region.y : 0));
  const w = Math.max(1, Math.floor(region ? region.width : width));
  const h = Math.max(1, Math.floor(region ? region.height : height));

  const clampedW = Math.min(w, width - x);
  const clampedH = Math.min(h, height - y);

  const { data } = ctx.getImageData(x, y, clampedW, clampedH);
  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;

  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3];
    if (alpha < 20) continue;
    r += data[i];
    g += data[i + 1];
    b += data[i + 2];
    count += 1;
  }

  if (!count) {
    throw new Error('No visible pixels found in selected area.');
  }

  return {
    r: Math.round(r / count),
    g: Math.round(g / count),
    b: Math.round(b / count)
  };
}

function getDominantRgbFromRegion(ctx, width, height, region) {
  const x = Math.max(0, Math.floor(region ? region.x : 0));
  const y = Math.max(0, Math.floor(region ? region.y : 0));
  const w = Math.max(1, Math.floor(region ? region.width : width));
  const h = Math.max(1, Math.floor(region ? region.height : height));

  const clampedW = Math.min(w, width - x);
  const clampedH = Math.min(h, height - y);
  const { data } = ctx.getImageData(x, y, clampedW, clampedH);

  const bins = new Map();
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3];
    if (alpha < 20) continue;

    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];

    const key = `${r >> 4}|${g >> 4}|${b >> 4}`;
    const entry = bins.get(key) || { count: 0, r: 0, g: 0, b: 0 };
    entry.count += 1;
    entry.r += r;
    entry.g += g;
    entry.b += b;
    bins.set(key, entry);
  }

  if (!bins.size) {
    throw new Error('No visible pixels found in selected area.');
  }

  let best = null;
  for (const entry of bins.values()) {
    if (!best || entry.count > best.count) best = entry;
  }

  return {
    r: Math.round(best.r / best.count),
    g: Math.round(best.g / best.count),
    b: Math.round(best.b / best.count)
  };
}

function getImageAverageRgb(source) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';

    img.onload = () => {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) {
        reject(new Error('Canvas context unavailable.'));
        return;
      }

      const size = 64;
      canvas.width = size;
      canvas.height = size;
      ctx.drawImage(img, 0, 0, size, size);

      const centerRegion = {
        x: size * 0.2,
        y: size * 0.2,
        width: size * 0.6,
        height: size * 0.6
      };

      try {
        resolve(getDominantRgbFromRegion(ctx, size, size, centerRegion));
      } catch (error) {
        reject(error);
      }
    };

    img.onerror = () => reject(new Error(`Failed to load image: ${source}`));
    img.src = source;
  });
}

async function runWithConcurrency(items, worker, limit) {
  const out = new Array(items.length);
  let cursor = 0;

  async function runWorker() {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      out[idx] = await worker(items[idx], idx);
    }
  }

  const workers = [];
  const count = Math.min(limit, items.length);
  for (let i = 0; i < count; i += 1) {
    workers.push(runWorker());
  }

  await Promise.all(workers);
  return out;
}

function paletteCacheKey(baseSwatches) {
  const signature = baseSwatches
    .map((s) => `${s.line}|${s.color}|${s.imageUrl}|${s.hex || ''}`)
    .join('||');
  return `astoria-palette::v2::${baseSwatches.length}::${signature}`;
}

function loadCachedPalette(key) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function saveCachedPalette(key, palette) {
  try {
    localStorage.setItem(key, JSON.stringify(palette));
  } catch {
    // Ignore localStorage write failures.
  }
}

async function fetchSwatches(forceRefresh = false) {
  const query = forceRefresh ? '?refresh=1' : '';
  const response = await fetch(`/api/swatches${query}`);
  if (!response.ok) {
    let details = '';
    try {
      const body = await response.json();
      details = body.error ? ` ${body.error}` : '';
    } catch {
      // Ignore non-JSON error body.
    }
    throw new Error(`Could not load Colorbook swatches.${details}`);
  }

  const data = await response.json();
  return data.swatches || [];
}

async function buildPalette(baseSwatches) {
  if (!baseSwatches.length) return [];

  const key = paletteCacheKey(baseSwatches);
  const cached = loadCachedPalette(key);
  if (cached && Array.isArray(cached) && cached.length === baseSwatches.length) {
    return cached;
  }

  statusText.textContent = `Analyzing ${baseSwatches.length} swatches...`;

  const palette = await runWithConcurrency(
    baseSwatches,
    async (swatch, index) => {
      const rgbFromHex = hexToRgb(swatch.hex);
      const rgb = rgbFromHex || (await getImageAverageRgb(`/api/image?url=${encodeURIComponent(swatch.imageUrl)}`));
      if ((index + 1) % 10 === 0 || index + 1 === baseSwatches.length) {
        statusText.textContent = `Analyzing swatches: ${index + 1}/${baseSwatches.length}`;
      }
      return {
        ...swatch,
        rgb,
        lab: rgbToLab(rgb)
      };
    },
    maxPaletteConcurrency
  );

  saveCachedPalette(key, palette);
  return palette;
}

function renderResults(matches) {
  resultsContainer.innerHTML = '';

  for (const match of matches) {
    const card = document.createElement('article');
    card.className = 'result-card';

    const chip = document.createElement('div');
    chip.className = 'swatch-chip';
    chip.style.background = rgbToHex(match.rgb);

    const main = document.createElement('div');
    main.className = 'result-main';
    const title = document.createElement('h3');
    title.textContent = `${match.line} - ${match.color}`;
    const subtitle = document.createElement('p');
    subtitle.textContent = `${rgbToHex(match.rgb)} | distance ${match.score.toFixed(2)}`;
    main.append(title, subtitle);

    const link = document.createElement('a');
    link.className = 'result-link';
    link.href = match.lineUrl;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = `Open ${match.line}`;

    card.append(chip, main, link);
    resultsContainer.append(card);
  }

  resultPanel.hidden = false;
}

function clamp(n, min, max) {
  return Math.min(Math.max(n, min), max);
}

function normalizeRect(a, b) {
  const x1 = Math.min(a.x, b.x);
  const y1 = Math.min(a.y, b.y);
  const x2 = Math.max(a.x, b.x);
  const y2 = Math.max(a.y, b.y);
  return {
    x: x1,
    y: y1,
    width: x2 - x1,
    height: y2 - y1
  };
}

function canvasPointFromEvent(event) {
  const rect = focusCanvas.getBoundingClientRect();
  const scaleX = focusCanvas.width / rect.width;
  const scaleY = focusCanvas.height / rect.height;
  const x = clamp((event.clientX - rect.left) * scaleX, 0, focusCanvas.width);
  const y = clamp((event.clientY - rect.top) * scaleY, 0, focusCanvas.height);
  return { x, y };
}

function drawFocusCanvas() {
  if (!uploadedImage) return;

  const ctx = focusCanvas.getContext('2d');
  if (!ctx) return;

  ctx.clearRect(0, 0, focusCanvas.width, focusCanvas.height);
  ctx.drawImage(uploadedImage, 0, 0, focusCanvas.width, focusCanvas.height);

  const activeRect = drawSelection || committedSelection;
  if (!activeRect || activeRect.width < 4 || activeRect.height < 4) return;

  ctx.save();
  ctx.fillStyle = 'rgba(20,20,20,0.32)';
  ctx.fillRect(0, 0, focusCanvas.width, focusCanvas.height);
  ctx.clearRect(activeRect.x, activeRect.y, activeRect.width, activeRect.height);
  ctx.strokeStyle = '#f6ede1';
  ctx.lineWidth = 2;
  ctx.setLineDash([6, 4]);
  ctx.strokeRect(activeRect.x, activeRect.y, activeRect.width, activeRect.height);
  ctx.restore();
}

function prepareFocusCanvas(image) {
  uploadedImage = image;
  drawSelection = null;
  committedSelection = null;

  const widthScale = previewMaxWidth / image.naturalWidth;
  const heightScale = previewMaxHeight / image.naturalHeight;
  const scale = Math.min(1, widthScale, heightScale);

  focusCanvas.width = Math.round(image.naturalWidth * scale);
  focusCanvas.height = Math.round(image.naturalHeight * scale);

  focusTool.hidden = false;
  resultPanel.hidden = true;
  drawFocusCanvas();
}

function loadUploadedImage(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const src = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(src);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(src);
      reject(new Error('Could not read uploaded image.'));
    };
    img.src = src;
  });
}

function getSelectionInImageSpace() {
  if (!uploadedImage) return null;

  const selected = committedSelection;
  if (!selected || selected.width < 4 || selected.height < 4) {
    return null;
  }

  const scaleX = uploadedImage.naturalWidth / focusCanvas.width;
  const scaleY = uploadedImage.naturalHeight / focusCanvas.height;

  return {
    x: selected.x * scaleX,
    y: selected.y * scaleY,
    width: selected.width * scaleX,
    height: selected.height * scaleY
  };
}

async function matchCurrentUpload() {
  if (!uploadedImage) {
    throw new Error('Upload an image first.');
  }

  const workingCanvas = document.createElement('canvas');
  workingCanvas.width = uploadedImage.naturalWidth;
  workingCanvas.height = uploadedImage.naturalHeight;
  const ctx = workingCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('Canvas context unavailable.');
  }

  ctx.drawImage(uploadedImage, 0, 0);
  const selectedRegion = getSelectionInImageSpace();
  const uploadRgb = getDominantRgbFromRegion(
    ctx,
    workingCanvas.width,
    workingCanvas.height,
    selectedRegion
  );
  const uploadLab = rgbToLab(uploadRgb);

  uploadColorText.textContent = selectedRegion
    ? `Selected furniture color estimate: ${rgbToHex(uploadRgb)}`
    : `No selection made, using full image color estimate: ${rgbToHex(uploadRgb)}`;

  const ranked = swatchesWithRgb
    .map((swatch) => ({
      ...swatch,
      score: deltaE76(uploadLab, swatch.lab)
    }))
    .sort((a, b) => a.score - b.score)
    .slice(0, 5);

  renderResults(ranked);
}

async function initialize(forceRefresh = false) {
  try {
    statusText.textContent = 'Loading Colorbook swatches...';
    swatches = await fetchSwatches(forceRefresh);
    statusText.textContent = `Loaded ${swatches.length} swatches. Building color palette...`;

    swatchesWithRgb = await buildPalette(swatches);
    statusText.textContent = `Ready: ${swatchesWithRgb.length} swatches analyzed.`;
  } catch (error) {
    statusText.textContent = `Setup failed: ${error.message}`;
  }
}

focusCanvas.addEventListener('pointerdown', (event) => {
  if (!uploadedImage) return;
  isDragging = true;
  dragStart = canvasPointFromEvent(event);
  drawSelection = { x: dragStart.x, y: dragStart.y, width: 0, height: 0 };
  focusCanvas.setPointerCapture(event.pointerId);
  drawFocusCanvas();
});

focusCanvas.addEventListener('pointermove', (event) => {
  if (!isDragging || !dragStart) return;
  const pt = canvasPointFromEvent(event);
  drawSelection = normalizeRect(dragStart, pt);
  drawFocusCanvas();
});

focusCanvas.addEventListener('pointerup', (event) => {
  if (!isDragging) return;
  isDragging = false;
  focusCanvas.releasePointerCapture(event.pointerId);

  if (drawSelection && drawSelection.width >= 4 && drawSelection.height >= 4) {
    committedSelection = drawSelection;
  }

  drawSelection = null;
  drawFocusCanvas();
});

focusCanvas.addEventListener('pointercancel', () => {
  isDragging = false;
  drawSelection = null;
  drawFocusCanvas();
});

uploadInput.addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  if (!file) return;

  if (!swatchesWithRgb.length) {
    statusText.textContent = 'Swatches are not ready yet. Please wait and try again.';
    return;
  }

  try {
    statusText.textContent = 'Loading uploaded photo...';
    const image = await loadUploadedImage(file);
    prepareFocusCanvas(image);
    statusText.textContent = 'Draw a box over the focus furniture piece, then click Match Selected Piece.';
  } catch (error) {
    statusText.textContent = `Upload failed: ${error.message}`;
  }
});

matchBtn.addEventListener('click', async () => {
  if (!swatchesWithRgb.length) {
    statusText.textContent = 'Swatches are not ready yet. Please wait and try again.';
    return;
  }

  try {
    statusText.textContent = 'Matching selected furniture color against Colorbook...';
    await matchCurrentUpload();
    statusText.textContent = 'Top 5 matches ready.';
  } catch (error) {
    statusText.textContent = `Match failed: ${error.message}`;
  }
});

clearSelectionBtn.addEventListener('click', () => {
  committedSelection = null;
  drawSelection = null;
  drawFocusCanvas();
  statusText.textContent = 'Selection cleared. Draw a new box or match full image.';
});

refreshBtn.addEventListener('click', async () => {
  await initialize(true);
});

initialize(false);
