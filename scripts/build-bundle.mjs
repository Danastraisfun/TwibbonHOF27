#!/usr/bin/env node
/**
 * Zero-dependency classic-script bundler so index.html works identically
 * on HTTP/HTTPS hosting AND when double-clicked locally via file://.
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const FILES = [
  'src/canvas-engine.js',
  'src/frames.js',
  'src/photo.js',
  'src/app.js',
];

function stripModuleSyntax(code, relPath) {
  // Remove multi-line or single-line import statements
  let cleaned = code.replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, '');
  // Convert `export async function` / `export function` / `export const` / `export let`
  cleaned = cleaned.replace(/^export\s+(?=(?:async\s+)?function\b|const\b|let\b|var\b|class\b)/gm, '');
  return `\n/* ==================== ${relPath} ==================== */\n${cleaned.trim()}\n`;
}

const parts = [
  '/*! Pra Hall of Fame 2026 — Twibbon Studio (Classic Bundle for HTTP & file://) */',
  '(function () {',
  "  'use strict';",
];

// Embed base64 frame fallbacks ONLY for local file:// protocol so canvas.toBlob() never taints
const frameMap = {};
for (const id of ['frame-01', 'frame-02', 'frame-03']) {
  const framePath = path.join(ROOT, 'assets', 'frames', `${id}.png`);
  if (fs.existsSync(framePath)) {
    const b64 = fs.readFileSync(framePath).toString('base64');
    frameMap[id] = `data:image/png;base64,${b64}`;
  }
}
parts.push(`  const FILE_PROTOCOL_FRAMES = ${JSON.stringify(frameMap)};`);

for (const rel of FILES) {
  const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  parts.push(stripModuleSyntax(src, rel));
}

parts.push('})();\n');

const outPath = path.join(ROOT, 'src/bundle.js');
fs.writeFileSync(outPath, parts.join('\n'), 'utf8');
console.log(`Built ${outPath} (${Math.round(fs.statSync(outPath).size / 1024)} KB)`);
