#!/usr/bin/env node
import fs from 'node:fs';
import {
  ensureProjectMigrated,
  loadSettings,
  resolveProjectPaths,
  scopePathsToPipeline,
  validateEditPlan,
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
  console.error('Usage: npm run validate-plan -- <project-slug> [--pipeline default]');
  process.exit(1);
}

const settings = loadSettings();
const paths = resolveProjectPaths(settings.workspaceDir, slug);
await ensureProjectMigrated(paths);
const { pipelinePaths, scopedPaths } = scopePathsToPipeline(paths, pipelineId);

if (!fs.existsSync(pipelinePaths.editPlanFile)) {
  console.error(`edit_plan.json not found at: ${pipelinePaths.editPlanFile}`);
  process.exit(1);
}

const plan = JSON.parse(fs.readFileSync(pipelinePaths.editPlanFile, 'utf8'));
const result = validateEditPlan(scopedPaths, plan);

console.log(JSON.stringify(result, null, 2));
process.exit(result.valid ? 0 : 1);
