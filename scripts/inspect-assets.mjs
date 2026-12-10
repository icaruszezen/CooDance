#!/usr/bin/env node
import {
  inspectProjectAssets,
  loadSettings,
  resolveProjectPaths,
} from '@coodance/core';

const args = process.argv.slice(2);
let thumbsPerVideo = 6;
let slug = '';

for (let i = 0; i < args.length; i++) {
  const tok = args[i];
  if (tok === '--thumbs' && i + 1 < args.length) {
    const parsed = Number(args[++i]);
    if (Number.isFinite(parsed) && parsed > 0) thumbsPerVideo = parsed;
  } else if (!tok.startsWith('--') && !slug) {
    slug = tok;
  }
}

if (!slug) {
  console.error('Usage: npm run inspect-assets -- <project-slug> [--thumbs 6]');
  process.exit(1);
}

const settings = loadSettings();
const paths = resolveProjectPaths(settings.workspaceDir, slug);
const manifest = await inspectProjectAssets(
  paths,
  { thumbsPerVideo },
  settings.ffmpeg,
  (progress, message) => {
    console.log(`[${String(Math.round(progress * 100)).padStart(3)}%] ${message}`);
  },
);

console.log(`✔ Manifest written: ${paths.assetsManifestFile} (${manifest.assets.length} assets)`);
