#!/usr/bin/env node
import {
  initProject,
  loadSettings,
  resolvePipelinePaths,
  seedDemoProject,
} from '@coodance/core';

const args = process.argv.slice(2);
let isDemo = false;
let title;
let providerArg;
let voiceArg;
let speedArg;
let slug = '';

for (let i = 0; i < args.length; i++) {
  const tok = args[i];
  if (tok === '--demo') {
    isDemo = true;
  } else if (tok === '--title' && i + 1 < args.length) {
    title = args[++i];
  } else if (tok === '--provider' && i + 1 < args.length) {
    providerArg = args[++i];
  } else if (tok === '--voice' && i + 1 < args.length) {
    voiceArg = args[++i];
  } else if (tok === '--speed' && i + 1 < args.length) {
    speedArg = args[++i];
  } else if (!tok.startsWith('--') && !slug) {
    slug = tok;
  }
}

if (!slug && isDemo) {
  slug = 'demo-coodance-launch';
}

if (!slug) {
  console.error(
    'Usage: npm run init-project -- <project-slug> [--title "Video Title"] [--demo] [--provider doubao|edge|local] [--voice <voice>] [--speed 1.08]',
  );
  process.exit(1);
}

const settings = loadSettings();
const hasDoubaoCreds = Boolean(settings.tts.doubao.appId && settings.tts.doubao.accessToken);
const effectiveDemoProvider =
  providerArg || (settings.tts.defaultProvider === 'doubao' && hasDoubaoCreds ? 'doubao' : undefined);

const paths = isDemo
  ? await seedDemoProject(settings.workspaceDir, slug, settings.ffmpeg, {
      tts: effectiveDemoProvider
        ? {
            provider: effectiveDemoProvider,
            voice: voiceArg,
            speed: speedArg ? Number(speedArg) : undefined,
            silenceThresholdDb: settings.tts.silenceThresholdDb,
            maxInternalPauseMs: settings.tts.maxInternalPauseMs,
            paragraphPauseMs: settings.tts.paragraphPauseMs,
            sentencePauseMs: settings.tts.sentencePauseMs,
            doubaoAppId: settings.tts.doubao.appId,
            doubaoAccessToken: settings.tts.doubao.accessToken,
            doubaoResourceId: settings.tts.doubao.resourceId,
            doubaoEndpoint: settings.tts.doubao.endpoint,
          }
        : undefined,
      onProgress: (_stage, progress, message) => {
        console.log(`[${String(Math.round(progress * 100)).padStart(3)}%] ${message}`);
      },
    })
  : await initProject(settings.workspaceDir, slug, { title });

const defaultPipePaths = resolvePipelinePaths(paths, 'default');
console.log(`✔ Project initialized at: ${paths.root}`);
console.log(`  - pipeline.json:  ${defaultPipePaths.pipelineFile}`);
console.log(`  - script.txt:     ${defaultPipePaths.scriptFile}`);
console.log(`  - edit_plan.json: ${defaultPipePaths.editPlanFile}`);
console.log(`  - assets/:        ${paths.assetsDir}`);
