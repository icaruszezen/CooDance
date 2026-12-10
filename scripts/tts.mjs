#!/usr/bin/env node
import {
  ensureProjectMigrated,
  loadSettings,
  resolveProjectPaths,
  runTtsPipeline,
  scopePathsToPipeline,
} from '@coodance/core';

const args = process.argv.slice(2);
const positional = [];
let pipelineId = 'default';
let provider;
let voice;
let speedRaw;
let forceRegenerate = false;

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--pipeline' && i + 1 < args.length) pipelineId = args[++i];
  else if (args[i] === '--provider' && i + 1 < args.length) provider = args[++i];
  else if (args[i] === '--voice' && i + 1 < args.length) voice = args[++i];
  else if (args[i] === '--speed' && i + 1 < args.length) speedRaw = args[++i];
  else if (args[i] === '--force') forceRegenerate = true;
  else if (!args[i].startsWith('--')) positional.push(args[i]);
}

const [slug] = positional;
if (!slug) {
  console.error(
    'Usage: npm run tts -- <project-slug> [--pipeline default] [--provider doubao|edge|local] [--voice <voice>] [--speed 1.05] [--force]',
  );
  process.exit(1);
}

const settings = loadSettings();
const paths = resolveProjectPaths(settings.workspaceDir, slug);
await ensureProjectMigrated(paths);
const { scopedPaths } = scopePathsToPipeline(paths, pipelineId);

const selectedProvider = provider || settings.tts.defaultProvider;
const timeline = await runTtsPipeline(
  scopedPaths,
  {
    provider: selectedProvider,
    voice:
      voice ||
      (selectedProvider === 'edge'
        ? settings.tts.edge.voice
        : selectedProvider === 'doubao'
          ? settings.tts.doubao.voiceType
          : 'studio-warm-zh'),
    speed: speedRaw ? Number(speedRaw) : settings.tts.defaultSpeed,
    silenceThresholdDb: settings.tts.silenceThresholdDb,
    maxInternalPauseMs: settings.tts.maxInternalPauseMs,
    paragraphPauseMs: settings.tts.paragraphPauseMs,
    sentencePauseMs: settings.tts.sentencePauseMs,
    forceRegenerate,
    doubaoAppId: settings.tts.doubao.appId,
    doubaoAccessToken: settings.tts.doubao.accessToken,
    doubaoResourceId: settings.tts.doubao.resourceId,
    doubaoEndpoint: settings.tts.doubao.endpoint,
  },
  settings.ffmpeg,
  (_stage, progress, message) => {
    console.log(`[${String(Math.round(progress * 100)).padStart(3)}%] ${message}`);
  },
);

console.log(`✔ Voiceover generated (${slug}/${pipelineId}): ${timeline.voiceoverFile} (${timeline.totalDurationSec}s)`);
