#!/usr/bin/env node
import {
  ensureProjectMigrated,
  loadSettings,
  resolveProjectPaths,
  scopePathsToPipeline,
  syncProjectForRemotionStudio,
} from '@coodance/core';

const args = process.argv.slice(2);
const positional = [];
let pipelineId = 'default';
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--pipeline' && i + 1 < args.length) pipelineId = args[++i];
  else if (!args[i].startsWith('--')) positional.push(args[i]);
}
const [slug] = positional;

if (!slug) {
  console.error('Usage: npm run sync -- <project-slug> [--pipeline default]');
  process.exit(1);
}

const settings = loadSettings();
const paths = resolveProjectPaths(settings.workspaceDir, slug);
await ensureProjectMigrated(paths);
const { scopedPaths } = scopePathsToPipeline(paths, pipelineId);
const result = syncProjectForRemotionStudio(scopedPaths);
console.log(`✔ Synced "${slug}/${pipelineId}" to Remotion Studio.`);
console.log(`  Run: npm run studio`);
console.log(`  Synced manifest: ${result.syncedJsonPath}`);
