/**
 * Frame Configuration Loader & Asset Validator
 * Dynamically loads frames from config/frames.json and validates:
 * - enabled flag
 * - valid PNG decode
 * - exact 1080 × 1920 dimensions
 * - genuine alpha transparency + primary photo window mask extraction
 */

import { CANVAS_WIDTH, CANVAS_HEIGHT, MASK_SCALE } from './canvas-engine.js';

const EXPECTED_WIDTH = CANVAS_WIDTH;
const EXPECTED_HEIGHT = CANVAS_HEIGHT;
const MASK_W = Math.round(EXPECTED_WIDTH / MASK_SCALE); // 108
const MASK_H = Math.round(EXPECTED_HEIGHT / MASK_SCALE); // 192
const MIN_TRANSPARENT_RATIO = 0.03; // At least 3% genuine transparent area for a photo window

const FALLBACK_SLOTS = [
  { id: 'frame-01', label: 'Frame 1', src: './assets/frames/frame-01.png', width: 1080, height: 1920, enabled: true },
  { id: 'frame-02', label: 'Frame 2', src: './assets/frames/frame-02.png', width: 1080, height: 1920, enabled: true },
  { id: 'frame-03', label: 'Frame 3', src: './assets/frames/frame-03.png', width: 1080, height: 1920, enabled: true },
];

/**
 * Resolve asset path relative to the document base URL (never a nested hash route).
 */
export function resolveAssetUrl(relativePath) {
  return new URL(relativePath, document.baseURI).href;
}

/**
 * Load an HTMLImageElement and verify it decodes properly.
 */
function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = async () => {
      try {
        if (typeof img.decode === 'function') {
          await img.decode();
        }
        resolve(img);
      } catch {
        // decode() may reject on some browsers even when onload succeeded with valid pixels
        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
          resolve(img);
        } else {
          reject(new Error('Gagal mendekode gambar frame.'));
        }
      }
    };
    img.onerror = () => reject(new Error('File frame tidak ditemukan atau rusak.'));
    img.src = url;
  });
}

/**
 * Analyze frame alpha channel at 1/10 scale (108 × 192):
 * 1) Confirms genuine alpha transparency exists.
 * 2) Finds significant transparent connected components (the photo window(s))
 *    so tiny anti-aliased edge transparency does not falsely trigger coverage warnings.
 */
function analyzeFrameAlpha(img) {
  const canvas = document.createElement('canvas');
  canvas.width = MASK_W;
  canvas.height = MASK_H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('Canvas 2D context tidak tersedia.');
  }

  ctx.clearRect(0, 0, MASK_W, MASK_H);
  ctx.drawImage(img, 0, 0, MASK_W, MASK_H);

  let imageData;
  try {
    imageData = ctx.getImageData(0, 0, MASK_W, MASK_H);
  } catch {
    if (window.location.protocol === 'file:') {
      return {
        hasAlphaWindow: true,
        transparentRatio: 0.4,
        points: new Float32Array(0),
      };
    }
    throw new Error('Aset frame tidak same-origin atau tidak dapat dibaca.');
  }

  const data = imageData.data;
  const totalPixels = MASK_W * MASK_H;
  const isTransparent = new Uint8Array(totalPixels);
  let transparentCount = 0;

  for (let i = 0; i < totalPixels; i += 1) {
    const alpha = data[i * 4 + 3];
    if (alpha < 200) {
      isTransparent[i] = 1;
      transparentCount += 1;
    }
  }

  const transparentRatio = transparentCount / totalPixels;
  if (transparentRatio < MIN_TRANSPARENT_RATIO) {
    return {
      hasAlphaWindow: false,
      transparentRatio,
      points: [],
    };
  }

  // Extract connected components of transparent pixels and keep primary photo window(s)
  // (>= 2% of total canvas area) so decorative hairline transparency is ignored.
  const visited = new Uint8Array(totalPixels);
  const components = [];
  const queue = new Int32Array(totalPixels);

  for (let start = 0; start < totalPixels; start += 1) {
    if (!isTransparent[start] || visited[start]) continue;

    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    visited[start] = 1;
    const pixels = [];

    while (head < tail) {
      const idx = queue[head++];
      pixels.push(idx);
      const x = idx % MASK_W;
      const y = (idx - x) / MASK_W;

      if (x > 0) {
        const left = idx - 1;
        if (isTransparent[left] && !visited[left]) {
          visited[left] = 1;
          queue[tail++] = left;
        }
      }
      if (x < MASK_W - 1) {
        const right = idx + 1;
        if (isTransparent[right] && !visited[right]) {
          visited[right] = 1;
          queue[tail++] = right;
        }
      }
      if (y > 0) {
        const up = idx - MASK_W;
        if (isTransparent[up] && !visited[up]) {
          visited[up] = 1;
          queue[tail++] = up;
        }
      }
      if (y < MASK_H - 1) {
        const down = idx + MASK_W;
        if (isTransparent[down] && !visited[down]) {
          visited[down] = 1;
          queue[tail++] = down;
        }
      }
    }

    components.push(pixels);
  }

  components.sort((a, b) => b.length - a.length);
  const minRegionSize = Math.floor(totalPixels * 0.02);
  const significantRegions = components.filter((comp) => comp.length >= minRegionSize);
  const activeRegions = significantRegions.length > 0 ? significantRegions : components.slice(0, 1);

  // Convert mask indices to logical canvas coordinates (center of each sampled cell)
  // Erode 1 cell from boundary to avoid anti-aliased edge false positives
  const regionSet = new Uint8Array(totalPixels);
  for (const comp of activeRegions) {
    for (let i = 0; i < comp.length; i += 1) {
      regionSet[comp[i]] = 1;
    }
  }

  const points = [];
  for (let y = 0; y < MASK_H; y += 1) {
    for (let x = 0; x < MASK_W; x += 1) {
      const idx = y * MASK_W + x;
      if (!regionSet[idx]) continue;

      // Check if interior or border pixel; keep interior points for crisp coverage check
      const isInterior =
        x > 0 &&
        x < MASK_W - 1 &&
        y > 0 &&
        y < MASK_H - 1 &&
        regionSet[idx - 1] &&
        regionSet[idx + 1] &&
        regionSet[idx - MASK_W] &&
        regionSet[idx + MASK_W];

      if (isInterior) {
        points.push((x + 0.5) * MASK_SCALE, (y + 0.5) * MASK_SCALE);
      }
    }
  }

  // Fallback if transparent area is narrow
  if (points.length === 0) {
    for (let i = 0; i < totalPixels; i += 1) {
      if (regionSet[i]) {
        const x = i % MASK_W;
        const y = (i - x) / MASK_W;
        points.push((x + 0.5) * MASK_SCALE, (y + 0.5) * MASK_SCALE);
      }
    }
  }

  return {
    hasAlphaWindow: true,
    transparentRatio,
    points: new Float32Array(points),
  };
}

/**
 * Fetch config/frames.json and validate every frame slot in parallel.
 */
export async function loadAndValidateFrames() {
  let rawConfigs = FALLBACK_SLOTS;

  try {
    const configUrl = resolveAssetUrl('./config/frames.json');
    const response = await fetch(configUrl, { cache: 'no-cache' });
    if (response.ok) {
      const parsed = await response.json();
      if (Array.isArray(parsed) && parsed.length > 0) {
        rawConfigs = parsed;
      }
    }
  } catch {
    // Use fallback slot definitions so UI still renders clean unavailable slots
  }

  const results = await Promise.all(
    rawConfigs.map(async (item, index) => {
      const id = typeof item?.id === 'string' && item.id.trim() ? item.id.trim() : `frame-0${index + 1}`;
      const label =
        typeof item?.label === 'string' && item.label.trim() ? item.label.trim() : `Frame ${index + 1}`;
      const src = typeof item?.src === 'string' ? item.src.trim() : '';
      const width = Number(item?.width) || EXPECTED_WIDTH;
      const height = Number(item?.height) || EXPECTED_HEIGHT;
      const enabled = item?.enabled !== false;

      if (!enabled || !src) {
        return {
          id,
          label,
          src,
          width,
          height,
          enabled: false,
          status: 'unavailable',
          reason: 'Template dinonaktifkan atau belum dikonfigurasi.',
          image: null,
          mask: null,
        };
      }

      try {
        const resolvedUrl = resolveAssetUrl(src);
        const isFileProtocol = window.location.protocol === 'file:';
        const inlineDataUrl =
          isFileProtocol && typeof FILE_PROTOCOL_FRAMES !== 'undefined' ? FILE_PROTOCOL_FRAMES[id] : null;
        const img = await loadImage(inlineDataUrl || resolvedUrl);

        if (img.naturalWidth !== EXPECTED_WIDTH || img.naturalHeight !== EXPECTED_HEIGHT) {
          return {
            id,
            label,
            src: resolvedUrl,
            width: img.naturalWidth,
            height: img.naturalHeight,
            enabled: false,
            status: 'unavailable',
            reason: `Dimensi frame harus ${EXPECTED_WIDTH} × ${EXPECTED_HEIGHT} px.`,
            image: null,
            mask: null,
          };
        }

        const analysis = analyzeFrameAlpha(img);
        if (!analysis.hasAlphaWindow) {
          return {
            id,
            label,
            src: resolvedUrl,
            width: EXPECTED_WIDTH,
            height: EXPECTED_HEIGHT,
            enabled: false,
            status: 'unavailable',
            reason: 'Frame tidak memiliki area transparan (alpha PNG).',
            image: null,
            mask: null,
          };
        }

        return {
          id,
          label,
          src: resolvedUrl,
          width: EXPECTED_WIDTH,
          height: EXPECTED_HEIGHT,
          enabled: true,
          status: 'ready',
          reason: '',
          image: img,
          mask: analysis.points,
        };
      } catch (err) {
        return {
          id,
          label,
          src,
          width,
          height,
          enabled: false,
          status: 'unavailable',
          reason: err instanceof Error ? err.message : 'Template belum tersedia.',
          image: null,
          mask: null,
        };
      }
    }),
  );

  return results;
}
