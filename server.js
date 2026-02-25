const express = require('express');
const cheerio = require('cheerio');

const app = express();
const PORT = process.env.PORT || 3000;

const COLORBOOK_URLS = [
  'https://www.astorialeather.com/colorbook',
  'https://astorialeather.com/colorbook',
  'https://r.jina.ai/http://www.astorialeather.com/colorbook'
];
const CACHE_TTL_MS = 60 * 60 * 1000;
const IMAGE_URL_RE = /https:\/\/cdn\.prod\.website-files\.com\/[^\s"'<>]+\.(?:png|jpe?g|webp)(?:\?[^\s"'<>]*)?/gi;
const IMAGE_URL_SINGLE_RE = /https:\/\/cdn\.prod\.website-files\.com\/[^\s"'<>]+\.(?:png|jpe?g|webp)(?:\?[^\s"'<>]*)?/i;
const NON_SWATCH_FILE_RE = /(logo|transparent|hero|banner|header|footer|background|source-book)/i;
const SWATCH_HINT_RE = /(icon|small|swatch|[A-Z]{1,3}\d{2,4}-[A-Z0-9]+)/i;

const LINE_LINKS = {
  Beacon: 'https://www.astorialeather.com/master-line-list/beacon-terracotta',
  Hudson: 'https://www.astorialeather.com/master-line-list/hudson-camouflage',
  Jefferson: 'https://www.astorialeather.com/master-line-list/jefferson-bordeaux',
  Lodge: 'https://www.astorialeather.com/master-line-list/lodge-biscotto',
  Palmer: 'https://www.astorialeather.com/master-line-list/palmer-almond',
  Renaissance: 'https://www.astorialeather.com/master-line-list/renaissance-aspen',
  Selden: 'https://www.astorialeather.com/master-line-list/selden-notte',
  Whitney: 'https://www.astorialeather.com/master-line-list/whitney-atomic'
};

const LINE_NAMES = new Set(Object.keys(LINE_LINKS));
const LINE_LIST = Array.from(LINE_NAMES);

let swatchCache = {
  fetchedAt: 0,
  swatches: []
};

function cleanLine(raw) {
  return raw.replace(/\s+/g, ' ').trim();
}

function shouldUseAsColor(candidate) {
  if (!candidate) return false;
  if (LINE_NAMES.has(candidate)) return false;
  if (candidate.length > 42) return false;
  if (/^(Featured|Spring|The Source Book|Home|Shop|About|Contact)$/i.test(candidate)) return false;
  return /^[A-Za-z0-9\-\s]+$/.test(candidate);
}

function normalizeWhitespace(value) {
  return value.replace(/\s+/g, ' ').trim();
}

function normalizeMultiline(value) {
  return value
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

function extractImageUrlFromImg($img) {
  const src = $img.attr('src');
  if (src && IMAGE_URL_SINGLE_RE.test(src) && !NON_SWATCH_FILE_RE.test(src)) {
    return src;
  }

  const srcset = $img.attr('srcset');
  if (!srcset) return null;
  const parts = srcset.split(',').map((p) => p.trim());
  for (const part of parts) {
    const first = part.split(' ')[0];
    if (first && IMAGE_URL_SINGLE_RE.test(first) && !NON_SWATCH_FILE_RE.test(first)) {
      return first;
    }
  }
  return null;
}

function findLineInText(text) {
  for (const line of LINE_LIST) {
    const lineRe = new RegExp(`\\b${line}\\b`, 'i');
    if (lineRe.test(text)) return line;
  }
  return null;
}

function getColorFromContext(line, contextText, fallbackText) {
  const lines = contextText
    .split('\n')
    .map((s) => normalizeWhitespace(s))
    .filter(Boolean);

  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].toLowerCase() !== line.toLowerCase()) continue;
    for (let j = i + 1; j <= i + 6 && j < lines.length; j += 1) {
      if (shouldUseAsColor(lines[j])) return lines[j];
    }
  }

  if (fallbackText) {
    const cleaned = normalizeWhitespace(fallbackText);
    if (cleaned) {
      const withoutLine = cleaned.replace(new RegExp(`\\b${line}\\b`, 'i'), '').replace(/^[\-\s]+/, '').trim();
      if (shouldUseAsColor(withoutLine)) return withoutLine;
    }
  }

  return null;
}

function extractHexNearText(text) {
  const match = text.match(/#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})\b/);
  return match ? match[0] : null;
}

function collectSwatchesFromImages($) {
  const swatches = [];
  const seen = new Set();

  $('img').each((_, imgEl) => {
    const $img = $(imgEl);
    const imageUrl = extractImageUrlFromImg($img);
    if (!imageUrl) return;
    if (!SWATCH_HINT_RE.test(imageUrl) || NON_SWATCH_FILE_RE.test(imageUrl)) return;

    const imgText = normalizeMultiline(
      `${$img.attr('alt') || ''} ${$img.attr('title') || ''} ${$img.attr('aria-label') || ''}`
    );

    let contextNode = $img;
    let bestContextText = imgText;
    let bestLine = findLineInText(bestContextText);
    let level = 0;
    while (!bestLine && level < 6) {
      contextNode = contextNode.parent();
      if (!contextNode || !contextNode.length) break;
      const txt = normalizeMultiline(contextNode.text() || '');
      if (txt.length > 0) {
        bestContextText = txt;
        bestLine = findLineInText(txt);
      }
      level += 1;
    }

    if (!bestLine) return;

    const color = getColorFromContext(bestLine, bestContextText, imgText);
    if (!color) return;

    const key = `${bestLine}::${color}`;
    if (seen.has(key)) return;
    seen.add(key);

    const nearText = `${bestContextText}\n${imgText}`;
    swatches.push({
      line: bestLine,
      color,
      imageUrl,
      lineUrl: LINE_LINKS[bestLine],
      hex: extractHexNearText(nearText),
      source: 'img-context'
    });
  });

  return swatches;
}

function collectLineColorPairs(lines) {
  const pairs = [];
  const seen = new Set();

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!LINE_NAMES.has(line)) continue;

    let color = null;
    for (let j = i + 1; j <= i + 6 && j < lines.length; j += 1) {
      if (shouldUseAsColor(lines[j])) {
        color = lines[j];
        break;
      }
    }

    if (!color) continue;

    const key = `${line}::${color}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push({ line, color });
  }

  return pairs;
}

function extractSwatchesFromHtml(html) {
  const $ = cheerio.load(html);
  const imgSwatches = collectSwatchesFromImages($);
  if (imgSwatches.length >= 20) {
    return imgSwatches;
  }

  const text = $.root().text();
  const lines = text
    .split('\n')
    .map(cleanLine)
    .filter(Boolean);

  const lineColorPairs = collectLineColorPairs(lines);
  const imageUrls = Array.from(
    new Set(
      (html.match(IMAGE_URL_RE) || []).filter(
        (url) => SWATCH_HINT_RE.test(url) && !NON_SWATCH_FILE_RE.test(url)
      )
    )
  );
  const usedImageIndexes = new Set();
  const swatches = [];

  for (let i = 0; i < lineColorPairs.length; i += 1) {
    const pair = lineColorPairs[i];
    const colorToken = pair.color.toLowerCase().replace(/[^a-z0-9]/g, '');
    let chosenIndex = -1;
    let bestDistance = Number.POSITIVE_INFINITY;

    for (let j = 0; j < imageUrls.length; j += 1) {
      if (usedImageIndexes.has(j)) continue;
      const fileName = imageUrls[j].split('/').pop()?.toLowerCase() || '';
      const normalizedFileName = fileName.replace(/[^a-z0-9]/g, '');
      if (colorToken && normalizedFileName.includes(colorToken)) {
        const distance = Math.abs(j - i);
        if (distance < bestDistance) {
          bestDistance = distance;
          chosenIndex = j;
        }
      }
    }

    if (chosenIndex === -1) {
      bestDistance = Number.POSITIVE_INFINITY;
      for (let j = 0; j < imageUrls.length; j += 1) {
        if (usedImageIndexes.has(j)) continue;
        const distance = Math.abs(j - i);
        if (distance < bestDistance) {
          bestDistance = distance;
          chosenIndex = j;
        }
      }
    }

    if (chosenIndex === -1) continue;
    usedImageIndexes.add(chosenIndex);

    swatches.push({
      line: pair.line,
      color: pair.color,
      imageUrl: imageUrls[chosenIndex],
      lineUrl: LINE_LINKS[pair.line],
      hex: null,
      source: 'ordered-fallback'
    });
  }

  return swatches;
}

async function fetchHtml(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);

  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'AstoriaColorbookMatcher/1.0'
      }
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    return response.text();
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchColorbookSwatches() {
  const attempts = [];

  for (const url of COLORBOOK_URLS) {
    try {
      const html = await fetchHtml(url);
      const swatches = extractSwatchesFromHtml(html);

      if (!swatches.length) {
        attempts.push(`${url}: no swatches parsed`);
        continue;
      }

      swatchCache = {
        fetchedAt: Date.now(),
        swatches
      };

      return swatches;
    } catch (error) {
      attempts.push(`${url}: ${error.message}`);
    }
  }

  throw new Error(`Colorbook fetch failed. Attempts: ${attempts.join(' | ')}`);
}

async function getSwatches(forceRefresh = false) {
  const cacheFresh = Date.now() - swatchCache.fetchedAt < CACHE_TTL_MS;
  if (!forceRefresh && cacheFresh && swatchCache.swatches.length) {
    return swatchCache.swatches;
  }
  return fetchColorbookSwatches();
}

function isAllowedImageUrl(urlString) {
  try {
    const parsed = new URL(urlString);
    const allowedHosts = new Set(['cdn.prod.website-files.com']);
    return parsed.protocol === 'https:' && allowedHosts.has(parsed.hostname);
  } catch {
    return false;
  }
}

app.use(express.static('public'));

app.get('/api/swatches', async (req, res) => {
  try {
    const forceRefresh = req.query.refresh === '1';
    const swatches = await getSwatches(forceRefresh);
    res.json({
      count: swatches.length,
      fetchedAt: new Date(swatchCache.fetchedAt).toISOString(),
      swatches
    });
  } catch (error) {
    res.status(500).json({
      error: error.message,
      hint: 'Try /api/swatches?refresh=1 to force refresh.'
    });
  }
});

app.get('/api/swatches/debug', async (req, res) => {
  try {
    const swatches = await getSwatches(req.query.refresh === '1');
    res.json({
      count: swatches.length,
      sample: swatches.slice(0, 60),
      bySource: swatches.reduce((acc, swatch) => {
        const source = swatch.source || 'unknown';
        acc[source] = (acc[source] || 0) + 1;
        return acc;
      }, {})
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/image', async (req, res) => {
  const { url } = req.query;

  if (!url || !isAllowedImageUrl(url)) {
    res.status(400).json({ error: 'Invalid or unsupported image URL.' });
    return;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);

  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'AstoriaColorbookMatcher/1.0'
      }
    });

    if (!response.ok) {
      res.status(response.status).json({ error: `Image fetch failed: HTTP ${response.status}` });
      return;
    }

    const contentType = response.headers.get('content-type') || 'application/octet-stream';
    const buf = Buffer.from(await response.arrayBuffer());

    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(buf);
  } catch (error) {
    res.status(500).json({ error: `Image proxy failed: ${error.message}` });
  } finally {
    clearTimeout(timeout);
  }
});

app.listen(PORT, () => {
  console.log(`Astoria Colorbook Matcher running at http://localhost:${PORT}`);
});
