#!/usr/bin/env node
import {
  PipelineRunner,
  defaultModuleRegistry,
  ensureProjectMigrated,
  getPipelineGraph,
  getProjectAllPipelineGraphs,
  loadSettings,
  resolveProjectPaths,
} from '@coodance/core';

const args = process.argv.slice(2);
const positional = [];
let pipelineId = 'default';
let mode = 'full';
let targetNodeId;
let topic;

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--pipeline' && i + 1 < args.length) pipelineId = args[++i];
  else if (args[i] === '--mode' && i + 1 < args.length) mode = args[++i];
  else if (args[i] === '--node' && i + 1 < args.length) targetNodeId = args[++i];
  else if (args[i] === '--topic' && i + 1 < args.length) topic = args[++i];
  else if (!args[i].startsWith('--')) positional.push(args[i]);
}
const [slug] = positional;

if (!slug) {
  console.error(
    'Usage: npm run run-pipeline -- <project-slug> [--pipeline default] [--mode full|single-node|from-node] [--node <nodeId>] [--topic "..."]',
  );
  process.exit(1);
}

const settings = loadSettings();
const paths = resolveProjectPaths(settings.workspaceDir, slug);
await ensureProjectMigrated(paths);
const graph = getPipelineGraph(paths, pipelineId);
const siblings = getProjectAllPipelineGraphs(paths);
const runner = new PipelineRunner(defaultModuleRegistry);

const { runId, promise } = runner.startRun({
  projectPaths: paths,
  pipelineId,
  graph,
  settings,
  mode,
  targetNodeId,
  triggerInputs: topic ? { topic } : undefined,
  siblingPipelines: siblings,
  onEvent: (ev) => {
    const pct = typeof ev.progress === 'number' ? `${String(Math.round(ev.progress * 100)).padStart(3)}%` : '   -';
    const nodeTag = ev.nodeId ? `[${ev.nodeId}]` : '[pipeline]';
    console.log(`[${pct}] ${nodeTag} ${ev.message}`);
  },
});

console.log(`Started pipeline run: ${runId} (${slug} / ${pipelineId})`);
const finalRec = await promise;
console.log(`\nFinal status: ${finalRec.status}`);
if (finalRec.pausedNodeId) {
  console.log(`Paused at review breakpoint: ${finalRec.pausedNodeId} (${finalRec.pausePhase})`);
}
if (finalRec.error) {
  console.error(`Error: ${finalRec.error}`);
  process.exit(1);
}
