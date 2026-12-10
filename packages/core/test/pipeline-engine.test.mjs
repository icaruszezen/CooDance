import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  AI_TOPIC_TEMPLATE_ID,
  CLASSIC_TEMPLATE_ID,
  ModuleRegistry,
  BUILTIN_NODE_MODULES,
  PipelineRunner,
  RenderJobManager,
  computeSentenceHash,
  createProjectPipeline,
  createProjectSnapshot,
  defaultModuleRegistry,
  deleteCustomTemplate,
  ensureProjectMigrated,
  executePipelineDag,
  exportPipelineToDsl,
  extractReferencedPipelines,
  generateAiVideo,
  getDefaultSettings,
  getPipelineGraph,
  getPipelineWorkspaceData,
  getProjectAllPipelineGraphs,
  getProjectSummary,
  getSnapshotDiff,
  importTemplateFromDsl,
  initProject,
  inspectProjectAssets,
  instantiateGraphFromTemplate,
  listAllTemplates,
  listProjectSnapshots,
  loadPipelineRunRecord,
  loadPipelineState,
  loadSettings,
  maskSettingsForClient,
  resolveLlmProfile,
  resolvePipelinePaths,
  resolveProjectPaths,
  resolveVariablePath,
  restoreProjectSnapshot,
  runTtsPipeline,
  saveCustomTemplate,
  savePipelineGraph,
  savePipelineRunRecord,
  savePipelineState,
  saveSettings,
  scopePathsToPipeline,
  snapshotTagExists,
  syncProjectForRemotionStudio,
  synthesizeWithDoubao,
  synthesizeWithEdgeTts,
  validatePipelineGraph,
} from '../dist/index.js';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeOfflineSettings(workspaceDir) {
  const settings = getDefaultSettings();
  settings.workspaceDir = workspaceDir;
  settings.tts.defaultProvider = 'local';
  settings.ai.apiKey = '';
  settings.ai.profiles = [
    { id: 'default', name: 'Offline', baseUrl: 'http://127.0.0.1', apiKey: '', model: 'mock' },
  ];
  settings.aiMedia.image.defaultAdapter = 'local-fallback';
  settings.aiMedia.video.defaultAdapter = 'local-fallback';
  return settings;
}

test('1. ModuleRegistry exposes all 14 atomic nodes across 5 categories', () => {
  const catalog = defaultModuleRegistry.listCatalog();
  assert.equal(catalog.length, 14);
  const types = new Set(catalog.map((m) => m.type));
  for (const expected of [
    'control.start',
    'control.end',
    'control.condition',
    'control.iterator',
    'script.ai-gen',
    'script.editor',
    'voice.tts',
    'media.ai-image',
    'media.ai-video',
    'media.asset-inspect',
    'media.asset-workshop',
    'editor.storyboard-plan',
    'editor.storyboard-edit',
    'editor.video-render',
  ]) {
    assert.ok(types.has(expected), `Missing node type ${expected}`);
  }
});

test('2. Graph validator detects cycles, illegal subflow boundary edges, and cross-pipeline cycles', () => {
  const now = new Date().toISOString();
  const cyclicGraph = {
    id: 'p1',
    name: 'Cycle',
    version: '2.0.0',
    createdAt: now,
    updatedAt: now,
    nodes: [
      { id: 'a', type: 'script.editor', label: 'A', position: { x: 0, y: 0 }, config: {} },
      { id: 'b', type: 'voice.tts', label: 'B', position: { x: 200, y: 0 }, config: {} },
    ],
    edges: [
      { id: 'e1', source: 'a', target: 'b' },
      { id: 'e2', source: 'b', target: 'a' },
    ],
  };
  const resCycle = validatePipelineGraph(cyclicGraph);
  assert.equal(resCycle.valid, false);
  assert.ok(resCycle.errors.some((e) => e.code === 'CYCLE_DETECTED'));

  // Cross-pipeline cycle: pA references pB and pB references pA
  const pA = {
    id: 'pA',
    name: 'A',
    version: '2.0.0',
    createdAt: now,
    updatedAt: now,
    nodes: [
      {
        id: 'start',
        type: 'control.start',
        label: 'Start',
        position: { x: 0, y: 0 },
        config: { variables: [{ key: 'ref', label: 'Ref', type: 'string', pipelineRef: '{{pipeline.pB.script}}' }] },
      },
    ],
    edges: [],
  };
  const pB = {
    id: 'pB',
    name: 'B',
    version: '2.0.0',
    createdAt: now,
    updatedAt: now,
    nodes: [
      {
        id: 'start',
        type: 'control.start',
        label: 'Start',
        position: { x: 0, y: 0 },
        config: { variables: [{ key: 'ref', label: 'Ref', type: 'string', pipelineRef: '{{pipeline.pA.script}}' }] },
      },
    ],
    edges: [],
  };
  const resCross = validatePipelineGraph(pA, defaultModuleRegistry, {
    siblingPipelines: { pA, pB },
  });
  assert.equal(resCross.valid, false);
  assert.ok(resCross.errors.some((e) => e.code === 'CROSS_PIPELINE_CYCLE'));
});

test('3. Multi-pipeline project: Classic template pause/resume + AI Topic Iterator sub-flow + Cross-pipeline ref', async () => {
  const wsDir = makeTempDir('coodance-test-ws-');
  const settings = makeOfflineSettings(wsDir);
  const runner = new PipelineRunner(defaultModuleRegistry);

  try {
    // 3a. Init project using Classic 4-Stage template
    const paths = await initProject(wsDir, 'multi-demo', {
      title: '多流水线端到端测试',
      templateId: CLASSIC_TEMPLATE_ID,
    });

    // Disable heavy Chromium Remotion render in unit test so we verify the full DAG + pause/resume quickly
    const classicGraph = getPipelineGraph(paths, 'default');
    const renderNode = classicGraph.nodes.find((n) => n.id === 'video_render');
    renderNode.disabled = true;
    savePipelineGraph(paths, 'default', classicGraph);

    // Run classic pipeline -> should pause at storyboard_edit reviewBreakpoint (pauseBefore: true)!
    const run1 = runner.startRun({
      projectPaths: paths,
      pipelineId: 'default',
      graph: classicGraph,
      settings,
      mode: 'full',
      siblingPipelines: getProjectAllPipelineGraphs(paths),
    });
    const recPaused = await run1.promise;
    assert.equal(recPaused.status, 'waiting_review');
    assert.equal(recPaused.pausedNodeId, 'storyboard_edit');
    assert.equal(recPaused.pausePhase, 'before');
    assert.equal(recPaused.nodeStates.voice_tts.status, 'succeeded');
    assert.equal(recPaused.nodeStates.asset_inspect.status, 'succeeded');
    assert.equal(recPaused.nodeStates.asset_workshop.status, 'succeeded');
    assert.equal(recPaused.nodeStates.storyboard_plan.status, 'succeeded');

    // Resume from review breakpoint -> should validate storyboard_edit and reach End!
    const resumed = runner.resumeRun({
      projectPaths: paths,
      pipelineId: 'default',
      runId: recPaused.runId,
      graph: classicGraph,
      settings,
      siblingPipelines: getProjectAllPipelineGraphs(paths),
    });
    const recDone = await resumed.promise;
    assert.equal(recDone.status, 'succeeded');
    assert.equal(recDone.nodeStates.storyboard_edit.status, 'succeeded');
    assert.equal(recDone.nodeStates.end.status, 'succeeded');

    // 3b. Add SECOND pipeline in SAME project using AI Topic-to-Video template (with Iterator sub-flow!)
    const aiGraph = createProjectPipeline(paths, {
      id: 'ai-auto',
      name: 'AI 主题一键成片分支',
      templateId: AI_TOPIC_TEMPLATE_ID,
      topic: '模块化多流水线自动化演示',
    });
    const aiRender = aiGraph.nodes.find((n) => n.id === 'video_render');
    aiRender.disabled = true;
    // Limit iterator items to 3 for crisp test speed
    const iterNode = aiGraph.nodes.find((n) => n.id === 'iter_visuals');
    iterNode.config.maxItems = 3;
    savePipelineGraph(paths, 'ai-auto', aiGraph);

    const run2 = runner.startRun({
      projectPaths: paths,
      pipelineId: 'ai-auto',
      graph: aiGraph,
      settings,
      mode: 'full',
      siblingPipelines: getProjectAllPipelineGraphs(paths),
    });
    const recAi = await run2.promise;
    assert.equal(recAi.status, 'succeeded', recAi.error || 'AI pipeline failed');
    assert.equal(recAi.nodeStates.ai_script.status, 'succeeded');
    assert.equal(recAi.nodeStates.iter_visuals.status, 'succeeded');
    assert.equal(recAi.nodeStates.iter_visuals.outputs.count, 3);
    assert.ok(fs.readdirSync(paths.aiImagesDir).length >= 3, 'Iterator should generate >=3 AI SVG assets into shared assets/ai-images/');

    // 3c. Add THIRD pipeline referencing pipeline.default.script (cross-pipeline collaboration!) + IF/ELSE branch
    const now = new Date().toISOString();
    const refGraph = createProjectPipeline(paths, {
      id: 'vertical-cut',
      name: '跨流水线竖屏衍生版',
      blank: true,
    });
    refGraph.nodes = [
      {
        id: 'start',
        type: 'control.start',
        label: '引用主片文案',
        position: { x: 0, y: 0 },
        config: {
          topic: '竖屏衍生版',
          variables: [
            {
              key: 'masterScript',
              label: '主片口播',
              type: 'string',
              pipelineRef: '{{pipeline.default.script}}',
            },
          ],
        },
      },
      {
        id: 'cond',
        type: 'control.condition',
        label: '检查主片文案非空',
        position: { x: 300, y: 0 },
        inputs: { value: '{{start.masterScript}}' },
        config: {
          logicalOperator: 'and',
          rules: [
            {
              id: 'r1',
              leftExpr: '{{value}}',
              operator: 'is_not_empty',
              handle: 'true',
            },
          ],
        },
      },
      {
        id: 'true_branch',
        type: 'script.editor',
        label: '复用主片脚本',
        position: { x: 600, y: -80 },
        inputs: { script: '{{start.masterScript}}' },
        config: { preferWorkspaceFile: false },
      },
      {
        id: 'false_branch',
        type: 'script.ai-gen',
        label: '兜底重生成',
        position: { x: 600, y: 100 },
        config: { topicOverride: 'Fallback' },
      },
      {
        id: 'end',
        type: 'control.end',
        label: '输出',
        position: { x: 920, y: 0 },
        config: {},
      },
    ];
    refGraph.edges = [
      { id: 'e1', source: 'start', target: 'cond' },
      { id: 'e2', source: 'cond', sourceHandle: 'true', target: 'true_branch' },
      { id: 'e3', source: 'cond', sourceHandle: 'false', target: 'false_branch' },
      { id: 'e4', source: 'true_branch', target: 'end' },
      { id: 'e5', source: 'false_branch', target: 'end' },
    ];
    savePipelineGraph(paths, 'vertical-cut', refGraph);

    // Run `vertical-cut` AND `ai-auto` (single-node) CONCURRENTLY in the same project!
    const [recRef, recSingle] = await Promise.all([
      runner.startRun({
        projectPaths: paths,
        pipelineId: 'vertical-cut',
        graph: refGraph,
        settings,
        mode: 'full',
        siblingPipelines: getProjectAllPipelineGraphs(paths),
      }).promise,
      runner.startRun({
        projectPaths: paths,
        pipelineId: 'ai-auto',
        graph: aiGraph,
        settings,
        mode: 'single-node',
        targetNodeId: 'storyboard_edit',
        siblingPipelines: getProjectAllPipelineGraphs(paths),
      }).promise,
    ]);

    assert.equal(recRef.status, 'succeeded', recRef.error || 'Ref pipeline failed');
    assert.equal(recRef.nodeStates.true_branch.status, 'succeeded');
    assert.equal(recRef.nodeStates.false_branch.status, 'skipped', 'Dead ELSE branch must be skipped');
    assert.equal(recSingle.status, 'succeeded');

    const summary = await getProjectSummary(wsDir, 'multi-demo');
    assert.equal(summary.pipelineCount, 3);
  } finally {
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});

test('4. Legacy v1.3.1 flat project auto-migrates cleanly with pre-migration Git snapshot', async () => {
  const wsDir = makeTempDir('coodance-test-legacy-');
  try {
    const paths = resolveProjectPaths(wsDir, 'legacy-ep01');
    fs.mkdirSync(path.join(paths.root, 'assets'), { recursive: true });
    fs.mkdirSync(path.join(paths.root, 'build'), { recursive: true });
    fs.mkdirSync(path.join(paths.root, 'out'), { recursive: true });

    fs.writeFileSync(path.join(paths.root, 'script.txt'), '# 开场\n这是旧版 v1.3.1 工程文案。\n', 'utf8');
    fs.writeFileSync(
      path.join(paths.root, 'edit_plan.json'),
      JSON.stringify({
        version: '1.0.0',
        theme: 'ivory-editorial',
        videoMeta: { title: '旧版测试视频', width: 1920, height: 1080, fps: 60 },
        subtitleStyle: { enabled: true, position: 'bottom', fontSize: 44, maxCharsPerLine: 22, highlightActive: true },
        chapters: [],
        scenes: [{ id: 's1', type: 'title-card', label: '开场', startSec: 0, endSec: 5, props: { heading: 'Hello' } }],
        overlays: [],
        sfxEvents: [],
      }),
      'utf8',
    );
    fs.writeFileSync(path.join(paths.root, 'build', 'voiceover.mp3'), Buffer.from('fake-mp3'));
    fs.writeFileSync(
      path.join(paths.root, 'build', 'audio_timeline.json'),
      JSON.stringify({
        version: '1.0.0',
        generatedAt: new Date().toISOString(),
        provider: 'local',
        voice: 'studio-warm-zh',
        speed: 1,
        sampleRate: 24000,
        totalDurationSec: 5,
        voiceoverFile: 'build/voiceover.mp3',
        subtitlesFile: 'build/subtitles.srt',
        waveformPeaks: [0.5],
        sentences: [],
        subtitles: [],
      }),
      'utf8',
    );

    const manifest = await ensureProjectMigrated(paths);
    assert.equal(manifest.schemaVersion, 2);
    assert.equal(manifest.title, '旧版测试视频');
    assert.equal(manifest.defaultPipelineId, 'default');

    const data = getPipelineWorkspaceData(paths, 'default');
    assert.ok(data.script.includes('旧版 v1.3.1 工程文案'));
    assert.equal(data.editPlan?.videoMeta.title, '旧版测试视频');
    assert.equal(data.timeline?.voiceoverFile, 'pipelines/default/workspace/build/voiceover.mp3');

    const snaps = await listProjectSnapshots(paths);
    assert.ok(snaps.length >= 1, 'Should have auto-backup snapshot before migration');
  } finally {
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});

test('5. Custom global templates & Dify-style Pipeline DSL export/import round-trip', () => {
  const tplDir = makeTempDir('coodance-test-tpl-');
  const prevEnv = process.env.COODANCE_TEMPLATES_DIR;
  process.env.COODANCE_TEMPLATES_DIR = tplDir;
  try {
    const all = listAllTemplates();
    assert.ok(all.some((t) => t.id === CLASSIC_TEMPLATE_ID));
    assert.ok(all.some((t) => t.id === AI_TOPIC_TEMPLATE_ID));

    const classic = all.find((t) => t.id === CLASSIC_TEMPLATE_ID);
    const saved = saveCustomTemplate({
      name: '我的高频混剪模板',
      description: '用于每周科技速报',
      tags: ['混剪', '周报'],
      graph: classic.graph,
    });
    assert.equal(saved.category, 'custom');

    const dsl = exportPipelineToDsl({
      ...saved.graph,
      id: 'preview',
      createdAt: saved.createdAt,
      updatedAt: saved.updatedAt,
    });
    assert.equal(dsl.schemaVersion, 'coodance-pipeline/v2');

    const imported = importTemplateFromDsl(JSON.stringify(dsl), '导入验证模板');
    assert.equal(imported.name, '导入验证模板');
    assert.equal(imported.graph.nodes.length, classic.graph.nodes.length);

    assert.equal(deleteCustomTemplate(saved.id), true);
    assert.equal(deleteCustomTemplate(imported.id), true);
  } finally {
    if (prevEnv === undefined) delete process.env.COODANCE_TEMPLATES_DIR;
    else process.env.COODANCE_TEMPLATES_DIR = prevEnv;
    fs.rmSync(tplDir, { recursive: true, force: true });
  }
});

test('6. Parallel review breakpoints (pauseBefore/pauseAfter/condition) and single-node bypass', async () => {
  const wsDir = makeTempDir('coodance-test-review-');
  const settings = makeOfflineSettings(wsDir);
  let execCounts = { a: 0, b: 0 };

  const customRegistry = new ModuleRegistry([
    ...BUILTIN_NODE_MODULES,
    {
      meta: {
        type: 'script.editor',
        category: 'script',
        title: 'Counter',
        titleEn: 'Counter',
        description: '',
        descriptionEn: '',
        icon: 'FileText',
        accentColor: '#f59e0b',
        inputs: [],
        outputs: [{ key: 'tag', label: 'Tag', labelEn: 'Tag', type: 'string' }],
        configFields: [],
        defaultConfig: {},
      },
      async execute(ctx) {
        const key = String(ctx.node.config?.counterKey || 'a');
        execCounts[key] = (execCounts[key] || 0) + 1;
        return { outputs: { tag: `${key}-run-${execCounts[key]}` }, summary: key };
      },
    },
  ]);

  const runner = new PipelineRunner(customRegistry);
  try {
    const paths = await initProject(wsDir, 'parallel-review', { templateId: 'blank' });
    const now = new Date().toISOString();

    // 6a. Parallel pauseBefore on both A and B (must NOT ping-pong deadlock)
    const graphBefore = {
      id: 'default',
      name: 'Parallel PauseBefore',
      version: '2.0.0',
      createdAt: now,
      updatedAt: now,
      nodes: [
        { id: 'start', type: 'control.start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
        {
          id: 'nodeA',
          type: 'script.editor',
          label: 'Node A',
          position: { x: 200, y: 0 },
          config: { counterKey: 'a' },
          reviewBreakpoint: { pauseBefore: true },
        },
        {
          id: 'nodeB',
          type: 'script.editor',
          label: 'Node B',
          position: { x: 200, y: 120 },
          config: { counterKey: 'b' },
          reviewBreakpoint: { pauseBefore: true },
        },
        { id: 'end', type: 'control.end', label: 'End', position: { x: 420, y: 60 }, config: {} },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'nodeA' },
        { id: 'e2', source: 'start', target: 'nodeB' },
        { id: 'e3', source: 'nodeA', target: 'end' },
        { id: 'e4', source: 'nodeB', target: 'end' },
      ],
    };
    savePipelineGraph(paths, 'default', graphBefore);

    // Single-node mode MUST NOT pause on pauseBefore
    const single = await runner.startRun({
      projectPaths: paths,
      pipelineId: 'default',
      graph: graphBefore,
      settings,
      mode: 'single-node',
      targetNodeId: 'nodeA',
    }).promise;
    assert.equal(single.status, 'succeeded');
    assert.equal(execCounts.a, 1);

    execCounts = { a: 0, b: 0 };
    const r1 = await runner.startRun({
      projectPaths: paths,
      pipelineId: 'default',
      graph: graphBefore,
      settings,
      mode: 'full',
    }).promise;
    assert.equal(r1.status, 'waiting_review');
    assert.equal(r1.pausedNodeId, 'nodeA');
    assert.equal(r1.pausePhase, 'before');

    const r2 = await runner.resumeRun({
      projectPaths: paths,
      pipelineId: 'default',
      runId: r1.runId,
      graph: graphBefore,
      settings,
    }).promise;
    assert.equal(r2.status, 'waiting_review');
    assert.equal(r2.pausedNodeId, 'nodeB');
    assert.equal(r2.pausePhase, 'before');

    const r3 = await runner.resumeRun({
      projectPaths: paths,
      pipelineId: 'default',
      runId: r1.runId,
      graph: graphBefore,
      settings,
    }).promise;
    assert.equal(r3.status, 'succeeded');
    assert.equal(execCounts.a, 1);
    assert.equal(execCounts.b, 1);

    // 6b. Parallel pauseAfter on both A and B (neither should be re-executed on resume!)
    execCounts = { a: 0, b: 0 };
    const graphAfter = {
      ...graphBefore,
      nodes: graphBefore.nodes.map((n) =>
        n.id === 'nodeA' || n.id === 'nodeB' ? { ...n, reviewBreakpoint: { pauseAfter: true } } : n,
      ),
    };
    savePipelineGraph(paths, 'default', graphAfter);

    const a1 = await runner.startRun({
      projectPaths: paths,
      pipelineId: 'default',
      graph: graphAfter,
      settings,
      mode: 'full',
    }).promise;
    assert.equal(a1.status, 'waiting_review');
    assert.equal(a1.pausedNodeId, 'nodeA');
    assert.equal(a1.pausePhase, 'after');
    assert.equal(execCounts.a, 1);
    assert.equal(execCounts.b, 1);

    const a2 = await runner.resumeRun({
      projectPaths: paths,
      pipelineId: 'default',
      runId: a1.runId,
      graph: graphAfter,
      settings,
    }).promise;
    assert.equal(a2.status, 'waiting_review');
    assert.equal(a2.pausedNodeId, 'nodeB');
    assert.equal(a2.pausePhase, 'after');
    assert.equal(execCounts.a, 1, 'nodeA must NOT re-execute');
    assert.equal(execCounts.b, 1, 'nodeB must NOT re-execute');

    const a3 = await runner.resumeRun({
      projectPaths: paths,
      pipelineId: 'default',
      runId: a1.runId,
      graph: graphAfter,
      settings,
    }).promise;
    assert.equal(a3.status, 'succeeded');
    assert.equal(execCounts.a, 1);
    assert.equal(execCounts.b, 1);

    // 6c. Condition node with pauseAfter must preserve its active branch on resume
    const condGraph = {
      id: 'default',
      name: 'Condition PauseAfter',
      version: '2.0.0',
      createdAt: now,
      updatedAt: now,
      nodes: [
        { id: 'start', type: 'control.start', label: 'Start', position: { x: 0, y: 0 }, config: { topic: 'no' } },
        {
          id: 'cond',
          type: 'control.condition',
          label: 'Cond',
          position: { x: 200, y: 0 },
          inputs: { value: '{{start.topic}}' },
          config: {
            logicalOperator: 'and',
            rules: [{ id: 'r1', leftExpr: '{{ value }}', operator: 'eq', rightValue: 'yes', handle: 'true' }],
          },
          reviewBreakpoint: { pauseAfter: true },
        },
        { id: 'tNode', type: 'script.editor', label: 'T', position: { x: 400, y: 0 }, config: { counterKey: 't' } },
        { id: 'fNode', type: 'script.editor', label: 'F', position: { x: 400, y: 120 }, config: { counterKey: 'f' } },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'cond' },
        { id: 'e2', source: 'cond', sourceHandle: 'true', target: 'tNode' },
        { id: 'e3', source: 'cond', sourceHandle: 'false', target: 'fNode' },
      ],
    };
    savePipelineGraph(paths, 'default', condGraph);

    const c1 = await runner.startRun({
      projectPaths: paths,
      pipelineId: 'default',
      graph: condGraph,
      settings,
      mode: 'full',
    }).promise;
    assert.equal(c1.status, 'waiting_review');
    assert.equal(c1.pausedNodeId, 'cond');

    const c2 = await runner.resumeRun({
      projectPaths: paths,
      pipelineId: 'default',
      runId: c1.runId,
      graph: condGraph,
      settings,
    }).promise;
    assert.equal(c2.status, 'succeeded');
    assert.equal(c2.nodeStates.tNode.status, 'skipped');
    assert.equal(c2.nodeStates.fNode.status, 'succeeded');
  } finally {
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});

test('7. Stale outputs do NOT leak across conditional branch switches on subsequent runs', async () => {
  const wsDir = makeTempDir('coodance-test-stale-');
  const settings = makeOfflineSettings(wsDir);
  const runner = new PipelineRunner(defaultModuleRegistry);

  try {
    const paths = await initProject(wsDir, 'stale-isolation', { templateId: 'blank' });
    const now = new Date().toISOString();
    const graph = {
      id: 'default',
      name: 'Branch Isolation',
      version: '2.0.0',
      createdAt: now,
      updatedAt: now,
      nodes: [
        { id: 'start', type: 'control.start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
        {
          id: 'cond',
          type: 'control.condition',
          label: 'Cond',
          position: { x: 200, y: 0 },
          inputs: { value: '{{start.topic}}' },
          config: {
            logicalOperator: 'and',
            rules: [{ id: 'r1', leftExpr: '{{value}}', operator: 'eq', rightValue: 'A', handle: 'true' }],
          },
        },
        {
          id: 'end_true',
          type: 'control.end',
          label: 'End True',
          position: { x: 450, y: 0 },
          config: { outputMappings: [{ key: 'branchVal', label: 'B', valueExpr: 'BRANCH_A' }] },
        },
        {
          id: 'end_false',
          type: 'control.end',
          label: 'End False',
          position: { x: 450, y: 120 },
          config: { outputMappings: [{ key: 'branchVal', label: 'B', valueExpr: 'BRANCH_B' }] },
        },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'cond' },
        { id: 'e2', source: 'cond', sourceHandle: 'true', target: 'end_true' },
        { id: 'e3', source: 'cond', sourceHandle: 'false', target: 'end_false' },
      ],
    };
    savePipelineGraph(paths, 'default', graph);

    const run1 = await runner.startRun({
      projectPaths: paths,
      pipelineId: 'default',
      graph,
      settings,
      triggerInputs: { topic: 'A' },
    }).promise;
    assert.equal(run1.status, 'succeeded');
    assert.equal(run1.finalOutputs.branchVal, 'BRANCH_A');

    // Run 2 switches branch -> end_true is skipped, finalOutputs MUST be BRANCH_B (not polluted by Run 1!)
    const run2 = await runner.startRun({
      projectPaths: paths,
      pipelineId: 'default',
      graph,
      settings,
      triggerInputs: { topic: 'B' },
    }).promise;
    assert.equal(run2.status, 'succeeded');
    assert.equal(run2.nodeStates.end_true.status, 'skipped');
    assert.equal(run2.nodeStates.end_false.status, 'succeeded');
    assert.equal(run2.finalOutputs.branchVal, 'BRANCH_B');

    // Explicitly running single-node on previously skipped end_true MUST execute it instead of skipping!
    const runSingleSkipped = await runner.startRun({
      projectPaths: paths,
      pipelineId: 'default',
      graph,
      settings,
      mode: 'single-node',
      targetNodeId: 'end_true',
    }).promise;
    assert.equal(runSingleSkipped.status, 'succeeded');
    assert.equal(runSingleSkipped.nodeStates.end_true.status, 'succeeded');
    assert.equal(runSingleSkipped.finalOutputs.branchVal, 'BRANCH_A');
  } finally {
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});

test('8. Mid-execution cancellation (top-level & inside skip-failed Iterator) + live getRun state', async () => {
  const wsDir = makeTempDir('coodance-test-cancel-');
  const settings = makeOfflineSettings(wsDir);
  let resolveSlowEntered;
  const slowEntered = new Promise((r) => {
    resolveSlowEntered = r;
  });

  const customRegistry = new ModuleRegistry([
    ...BUILTIN_NODE_MODULES,
    {
      meta: {
        type: 'script.ai-gen',
        category: 'script',
        title: 'Slow Node',
        titleEn: 'Slow Node',
        description: '',
        descriptionEn: '',
        icon: 'Sparkles',
        accentColor: '#f59e0b',
        inputs: [],
        outputs: [{ key: 'out', label: 'Out', labelEn: 'Out', type: 'string' }],
        configFields: [],
        defaultConfig: {},
      },
      async execute(ctx) {
        resolveSlowEntered?.();
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 5000);
          ctx.abortSignal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              reject(new Error('Aborted in slow node'));
            },
            { once: true },
          );
        });
        return { outputs: { out: 'done' } };
      },
    },
  ]);

  const runner = new PipelineRunner(customRegistry);
  try {
    const paths = await initProject(wsDir, 'cancel-demo', { templateId: 'blank' });
    const now = new Date().toISOString();
    const graph = {
      id: 'default',
      name: 'Cancel Iterator',
      version: '2.0.0',
      createdAt: now,
      updatedAt: now,
      nodes: [
        { id: 'start', type: 'control.start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
        {
          id: 'iter',
          type: 'control.iterator',
          label: 'Iter',
          position: { x: 200, y: 0 },
          config: { itemsExpr: '["x","y","z"]', concurrency: 1, errorStrategy: 'skip-failed' },
        },
        {
          id: 'slow_child',
          type: 'script.ai-gen',
          label: 'Slow Child',
          parentId: 'iter',
          position: { x: 20, y: 60 },
          config: {},
        },
      ],
      edges: [{ id: 'e1', source: 'start', target: 'iter' }],
    };
    savePipelineGraph(paths, 'default', graph);

    const started = runner.startRun({
      projectPaths: paths,
      pipelineId: 'default',
      graph,
      settings,
    });

    await slowEntered;
    // Live getRun must return active nodeStates (not stale empty initialRecord!)
    const liveRec = runner.getRun(paths, 'default', started.runId);
    assert.ok(liveRec);
    assert.equal(liveRec.nodeStates.iter?.status, 'running');
    // Wrong pipelineId must NOT expose another pipeline's active run
    assert.equal(runner.getRun(paths, 'other-pipeline', started.runId), null);

    // Cancel while inside skip-failed Iterator -> must end as 'cancelled', NOT 'failed' or 'succeeded'
    assert.equal(runner.cancelRun(paths, 'default', started.runId), true);
    const finalRec = await started.promise;
    assert.equal(finalRec.status, 'cancelled');
  } finally {
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});

test('9. Validator security, self-parenting, nested containers, self-pipeline cycle, prototype guard & Condition/Iterator edge cases', async () => {
  const now = new Date().toISOString();

  // 9a. Self-parenting & nested containers & self-pipeline reference
  const badGraph = {
    id: 'pSelf',
    name: 'Bad Graph',
    version: '2.0.0',
    createdAt: now,
    updatedAt: now,
    nodes: [
      {
        id: 'iter1',
        type: 'control.iterator',
        label: 'Iter 1',
        parentId: 'iter1',
        position: { x: 0, y: 0 },
        config: {},
      },
      {
        id: 'iter2',
        type: 'control.iterator',
        label: 'Iter 2',
        position: { x: 0, y: 0 },
        config: {},
      },
      {
        id: 'iter_nested',
        type: 'control.iterator',
        label: 'Nested Iter',
        parentId: 'iter2',
        position: { x: 20, y: 20 },
        config: {},
      },
      {
        id: 'start',
        type: 'control.start',
        label: 'Start',
        position: { x: 0, y: 0 },
        config: {
          variables: [{ key: 'selfRef', label: 'Self', type: 'string', pipelineRef: '{{pipeline.pSelf.script}}' }],
        },
      },
    ],
    edges: [],
  };
  const check = validatePipelineGraph(badGraph);
  assert.equal(check.valid, false);
  assert.ok(check.errors.some((e) => e.code === 'SELF_PARENT_CONTAINER'));
  assert.ok(check.errors.some((e) => e.code === 'NESTED_CONTAINER_UNSUPPORTED'));
  assert.ok(check.errors.some((e) => e.code === 'CROSS_PIPELINE_CYCLE'));

  // 9b. Prototype property access blocked
  const protoScope = { nodeOutputs: { n1: { safe: 'ok' } }, triggerInputs: {} };
  assert.equal(resolveVariablePath('n1.safe', protoScope), 'ok');
  assert.equal(resolveVariablePath('n1.toString', protoScope), undefined);
  assert.equal(resolveVariablePath('n1.constructor', protoScope), undefined);
  assert.equal(resolveVariablePath('n1.__proto__', protoScope), undefined);

  // 9c. Condition strict numeric comparison ("" must NOT coerce to 0) + nested {{value.count}}
  const wsDir = makeTempDir('coodance-test-edge-');
  const settings = makeOfflineSettings(wsDir);
  const runner = new PipelineRunner(defaultModuleRegistry);
  try {
    const paths = await initProject(wsDir, 'edge-cases', { templateId: 'blank' });
    const edgeGraph = {
      id: 'default',
      name: 'Edge Cases',
      version: '2.0.0',
      createdAt: now,
      updatedAt: now,
      nodes: [
        {
          id: 'start',
          type: 'control.start',
          label: 'Start',
          position: { x: 0, y: 0 },
          config: { topic: '', variables: [{ key: 'meta', label: 'Meta', type: 'json', defaultValue: { count: 5 } }] },
        },
        {
          id: 'cond_empty_gt',
          type: 'control.condition',
          label: 'Empty GT -1',
          position: { x: 200, y: 0 },
          inputs: { value: '{{start.topic}}' },
          config: {
            logicalOperator: 'and',
            rules: [{ id: 'r1', leftExpr: '{{value}}', operator: 'gt', rightValue: '-1', handle: 'true' }],
          },
        },
        {
          id: 'cond_nested',
          type: 'control.condition',
          label: 'Nested Value Count',
          position: { x: 200, y: 120 },
          inputs: { value: '{{start.meta}}' },
          config: {
            logicalOperator: 'and',
            rules: [{ id: 'r2', leftExpr: '{{ value.count }}', operator: 'gte', rightValue: '5', handle: 'true' }],
          },
        },
        {
          id: 'iter_nan',
          type: 'control.iterator',
          label: 'Iterator NaN Concurrency & JSON Object String',
          position: { x: 200, y: 240 },
          config: {
            itemsExpr: '{"items":["one","two"]}',
            concurrency: 'not-a-number',
            maxItems: 'bad',
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'cond_empty_gt' },
        { id: 'e2', source: 'start', target: 'cond_nested' },
        { id: 'e3', source: 'start', target: 'iter_nan' },
      ],
    };
    savePipelineGraph(paths, 'default', edgeGraph);

    const rec = await runner.startRun({ projectPaths: paths, pipelineId: 'default', graph: edgeGraph, settings }).promise;
    assert.equal(rec.status, 'succeeded', rec.error);
    assert.equal(rec.nodeStates.cond_empty_gt.outputs.matched, false, 'Empty string must not satisfy > -1');
    assert.equal(rec.nodeStates.cond_nested.outputs.matched, true, '{{ value.count }} >= 5 should match');
    assert.equal(rec.nodeStates.iter_nan.outputs.count, 2, 'JSON object string & NaN concurrency should run 2 items');
  } finally {
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});

test('10. Settings default LLM profile stays synced on saveSettings & concurrent Git snapshots serialize safely', async () => {
  const cfgDir = makeTempDir('coodance-test-cfg-');
  const wsDir = makeTempDir('coodance-test-snaps-');
  const prevCfg = process.env.COODANCE_CONFIG_DIR;
  process.env.COODANCE_CONFIG_DIR = cfgDir;
  try {
    // Simulate SettingsModal: load masked settings, modify top-level ai.baseUrl/model/apiKey while sending untouched profiles
    const initial = maskSettingsForClient(loadSettings());
    const updatedPayload = structuredClone(initial);
    updatedPayload.ai.baseUrl = 'https://api.deepseek.com/v1';
    updatedPayload.ai.model = 'deepseek-chat';
    updatedPayload.ai.apiKey = 'sk-test-secret-key';

    saveSettings(updatedPayload);
    const reloaded = loadSettings();
    const resolvedProfile = resolveLlmProfile(reloaded, 'default');
    assert.equal(resolvedProfile.baseUrl, 'https://api.deepseek.com/v1');
    assert.equal(resolvedProfile.model, 'deepseek-chat');
    assert.equal(resolvedProfile.apiKey, 'sk-test-secret-key');

    // Concurrent Git snapshots on the same project must NOT fail with index.lock or duplicate tag errors
    const paths = await initProject(wsDir, 'concurrent-snaps');
    const results = await Promise.all([
      createProjectSnapshot(paths, 'Parallel snap 1'),
      createProjectSnapshot(paths, 'Parallel snap 2'),
      createProjectSnapshot(paths, 'Parallel snap 3'),
      createProjectSnapshot(paths, 'Parallel snap 4'),
    ]);
    assert.equal(results.length, 4);
    const uniqueTags = new Set(results.map((r) => r.tag));
    assert.equal(uniqueTags.size, 4, 'All 4 concurrent snapshots should get unique tags');
  } finally {
    if (prevCfg === undefined) delete process.env.COODANCE_CONFIG_DIR;
    else process.env.COODANCE_CONFIG_DIR = prevCfg;
    fs.rmSync(cfgDir, { recursive: true, force: true });
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});

test('11. Phantom project rejection, case-variant pipelineId guard, deleted-node state pruning & single-node finalOutputs preservation', async () => {
  const wsDir = makeTempDir('coodance-test-guards-');
  const settings = makeOfflineSettings(wsDir);
  let releaseSlow;
  let markSlowEntered;
  const slowEntered = new Promise((r) => {
    markSlowEntered = r;
  });
  const slowGate = new Promise((r) => {
    releaseSlow = r;
  });

  const customRegistry = new ModuleRegistry([
    ...BUILTIN_NODE_MODULES,
    {
      meta: {
        type: 'script.ai-gen',
        category: 'script',
        title: 'Gate Node',
        titleEn: 'Gate Node',
        description: '',
        descriptionEn: '',
        icon: 'Sparkles',
        accentColor: '#f59e0b',
        inputs: [],
        outputs: [{ key: 'out', label: 'Out', labelEn: 'Out', type: 'string' }],
        configFields: [],
        defaultConfig: {},
      },
      async execute() {
        markSlowEntered?.();
        await slowGate;
        return { outputs: { out: 'gated-ok' } };
      },
    },
  ]);

  const runner = new PipelineRunner(customRegistry);
  try {
    // 11a. ensureProjectMigrated MUST reject non-existent project and never create phantom dir
    const ghostPaths = resolveProjectPaths(wsDir, 'nonexistent-ghost-proj');
    await assert.rejects(() => ensureProjectMigrated(ghostPaths), /not found|does not exist/i);
    assert.equal(fs.existsSync(ghostPaths.root), false, 'ensureProjectMigrated must not create phantom directory');

    // 11b. Case-variant pipelineId ('default' vs 'Default') must be treated as the same pipeline
    const paths = await initProject(wsDir, 'guard-proj', { templateId: 'blank' });
    const now = new Date().toISOString();
    const graph = {
      id: 'default',
      name: 'Guard Test',
      version: '2.0.0',
      createdAt: now,
      updatedAt: now,
      nodes: [
        { id: 'start', type: 'control.start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
        { id: 'slow', type: 'script.ai-gen', label: 'Slow', position: { x: 200, y: 0 }, config: {} },
        { id: 'temp_node', type: 'script.editor', label: 'Temp', position: { x: 200, y: 120 }, config: {} },
        {
          id: 'end',
          type: 'control.end',
          label: 'End',
          position: { x: 400, y: 0 },
          config: { outputMappings: [{ key: 'exportedKey', label: 'Exp', valueExpr: '{{slow.out}}' }] },
        },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'slow' },
        { id: 'e2', source: 'slow', target: 'end' },
      ],
    };
    savePipelineGraph(paths, 'default', graph);

    const run1 = runner.startRun({ projectPaths: paths, pipelineId: 'default', graph, settings });
    await slowEntered;
    assert.throws(
      () => runner.startRun({ projectPaths: paths, pipelineId: 'Default', graph, settings }),
      /正在运行中|already running/i,
      'Case-variant pipelineId must be blocked by duplicate-run guard',
    );
    // Scoped lookup with case variant must find the active run
    assert.ok(runner.getRun(paths, 'Default', run1.runId));

    releaseSlow?.();
    const done1 = await run1.promise;
    assert.equal(done1.status, 'succeeded');
    assert.equal(done1.finalOutputs.exportedKey, 'gated-ok');

    // 11c. single-node run on start MUST preserve state.finalOutputs from the full run
    const singleRun = await runner.startRun({
      projectPaths: paths,
      pipelineId: 'default',
      graph,
      settings,
      mode: 'single-node',
      targetNodeId: 'start',
    }).promise;
    assert.equal(singleRun.status, 'succeeded');
    const wsAfterSingle = getPipelineWorkspaceData(paths, 'default');
    assert.equal(
      wsAfterSingle.state.finalOutputs?.exportedKey,
      'gated-ok',
      'single-node run on non-end node must not wipe persisted state.finalOutputs',
    );

    // 11d. savePipelineGraph deleting a node must prune it from state.nodeStates
    assert.ok(wsAfterSingle.state.nodeStates.temp_node);
    const trimmedGraph = {
      ...graph,
      nodes: graph.nodes.filter((n) => n.id !== 'temp_node'),
    };
    savePipelineGraph(paths, 'default', trimmedGraph);
    const wsAfterDelete = getPipelineWorkspaceData(paths, 'default');
    assert.equal(
      wsAfterDelete.state.nodeStates.temp_node,
      undefined,
      'Deleted node must be pruned from state.nodeStates on load',
    );
  } finally {
    releaseSlow?.();
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});

test('12. Cancel edge cases: non-abort-aware node, parallel pauseAfter cancel, Iterator child throw & delete-while-running', async () => {
  const wsDir = makeTempDir('coodance-test-cancel-edge-');
  const settings = makeOfflineSettings(wsDir);
  let markSlowIn;
  let releaseSlow;
  const slowIn = new Promise((r) => {
    markSlowIn = r;
  });
  const slowHold = new Promise((r) => {
    releaseSlow = r;
  });

  const customRegistry = new ModuleRegistry([
    ...BUILTIN_NODE_MODULES,
    {
      meta: {
        type: 'script.ai-gen',
        category: 'script',
        title: 'NonAbortSlow',
        titleEn: 'NonAbortSlow',
        description: '',
        descriptionEn: '',
        icon: 'Sparkles',
        accentColor: '#f59e0b',
        inputs: [],
        outputs: [{ key: 'val', label: 'Val', labelEn: 'Val', type: 'string' }],
        configFields: [],
        defaultConfig: {},
      },
      async execute(ctx) {
        if (ctx.node.config?.mode === 'throw') {
          throw new Error('Intentional child failure');
        }
        if (ctx.node.config?.mode === 'slow') {
          markSlowIn?.();
          // Intentionally ignores abortSignal and resolves ok: true after delay
          await slowHold;
          return { outputs: { val: 'finished-late' } };
        }
        return { outputs: { val: 'fast' } };
      },
    },
  ]);

  const runner = new PipelineRunner(customRegistry);
  try {
    const paths = await initProject(wsDir, 'cancel-edge', { templateId: 'blank' });
    const now = new Date().toISOString();

    // 12a. Cancel while non-abort-aware node is running -> node must end 'cancelled', NOT stuck 'running'
    const cancelGraph = {
      id: 'default',
      name: 'NonAbort Cancel',
      version: '2.0.0',
      createdAt: now,
      updatedAt: now,
      nodes: [
        { id: 'start', type: 'control.start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
        { id: 'slow', type: 'script.ai-gen', label: 'Slow', position: { x: 200, y: 0 }, config: { mode: 'slow' } },
      ],
      edges: [{ id: 'e1', source: 'start', target: 'slow' }],
    };
    savePipelineGraph(paths, 'default', cancelGraph);
    const runCancel = runner.startRun({ projectPaths: paths, pipelineId: 'default', graph: cancelGraph, settings });
    await slowIn;
    assert.equal(runner.cancelRun(paths, 'default', runCancel.runId), true);
    releaseSlow?.();
    const recCancel = await runCancel.promise;
    assert.equal(recCancel.status, 'cancelled');
    assert.equal(recCancel.nodeStates.slow.status, 'cancelled', 'Non-abort-aware node must not remain running');

    // 12b. Parallel pauseAfter cancel must clear ALL waiting_review nodes
    const pauseGraph = {
      id: 'p_pause',
      name: 'Parallel Pause Cancel',
      version: '2.0.0',
      createdAt: now,
      updatedAt: now,
      nodes: [
        { id: 'start', type: 'control.start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
        {
          id: 'pA',
          type: 'script.ai-gen',
          label: 'PA',
          position: { x: 200, y: 0 },
          config: {},
          reviewBreakpoint: { pauseBefore: false, pauseAfter: true },
        },
        {
          id: 'pB',
          type: 'script.ai-gen',
          label: 'PB',
          position: { x: 200, y: 120 },
          config: {},
          reviewBreakpoint: { pauseBefore: false, pauseAfter: true },
        },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'pA' },
        { id: 'e2', source: 'start', target: 'pB' },
      ],
    };
    createProjectPipeline(paths, { id: 'p_pause', name: 'Parallel Pause', blank: true });
    savePipelineGraph(paths, 'p_pause', pauseGraph);
    const recPaused = await runner.startRun({ projectPaths: paths, pipelineId: 'p_pause', graph: pauseGraph, settings }).promise;
    assert.equal(recPaused.status, 'waiting_review');
    assert.equal(recPaused.nodeStates.pA.status, 'waiting_review');
    assert.equal(recPaused.nodeStates.pB.status, 'waiting_review');
    assert.equal(runner.cancelRun(paths, 'p_pause', recPaused.runId), true);
    const wsAfterPauseCancel = getPipelineWorkspaceData(paths, 'p_pause');
    assert.equal(wsAfterPauseCancel.state.nodeStates.pA.status, 'cancelled');
    assert.equal(wsAfterPauseCancel.state.nodeStates.pB.status, 'cancelled');

    // 12c. Iterator child failure must set child node state to 'failed' (never stuck 'running')
    const iterFailGraph = {
      id: 'p_iter_fail',
      name: 'Iter Fail',
      version: '2.0.0',
      createdAt: now,
      updatedAt: now,
      nodes: [
        { id: 'start', type: 'control.start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
        {
          id: 'iter',
          type: 'control.iterator',
          label: 'Iter',
          position: { x: 200, y: 0 },
          config: { itemsExpr: '["a"]', concurrency: 1, errorStrategy: 'fail-fast' },
        },
        {
          id: 'bad_child',
          type: 'script.ai-gen',
          label: 'Bad Child',
          parentId: 'iter',
          position: { x: 20, y: 60 },
          config: { mode: 'throw' },
        },
      ],
      edges: [{ id: 'e1', source: 'start', target: 'iter' }],
    };
    createProjectPipeline(paths, { id: 'p_iter_fail', name: 'Iter Fail', blank: true });
    savePipelineGraph(paths, 'p_iter_fail', iterFailGraph);
    const recIterFail = await runner.startRun({
      projectPaths: paths,
      pipelineId: 'p_iter_fail',
      graph: iterFailGraph,
      settings,
    }).promise;
    assert.equal(recIterFail.status, 'failed');
    assert.equal(recIterFail.nodeStates.bad_child.status, 'failed', 'Failed iterator child must not stay running');
    assert.match(recIterFail.nodeStates.bad_child.error || '', /Intentional child failure/);

    // 12d. Deleting project while a run is active (with cancelActiveRunsForScopeAndWait) must NOT resurrect directory
    const delPaths = await initProject(wsDir, 'delete-race', { templateId: 'blank' });
    let markDelIn;
    const delIn = new Promise((r) => {
      markDelIn = r;
    });
    const delRegistry = new ModuleRegistry([
      ...BUILTIN_NODE_MODULES,
      {
        meta: {
          type: 'script.ai-gen',
          category: 'script',
          title: 'DelSlow',
          titleEn: 'DelSlow',
          description: '',
          descriptionEn: '',
          icon: 'Sparkles',
          accentColor: '#f59e0b',
          inputs: [],
          outputs: [],
          configFields: [],
          defaultConfig: {},
        },
        async execute(ctx) {
          markDelIn?.();
          await new Promise((r) => setTimeout(r, 80));
          if (ctx.abortSignal.aborted) throw new Error('aborted');
          return { outputs: {} };
        },
      },
    ]);
    const delRunner = new PipelineRunner(delRegistry);
    const delGraph = {
      id: 'default',
      name: 'Del Race',
      version: '2.0.0',
      createdAt: now,
      updatedAt: now,
      nodes: [
        { id: 'start', type: 'control.start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
        { id: 's', type: 'script.ai-gen', label: 'S', position: { x: 200, y: 0 }, config: {} },
      ],
      edges: [{ id: 'e1', source: 'start', target: 's' }],
    };
    savePipelineGraph(delPaths, 'default', delGraph);
    const delRun = delRunner.startRun({ projectPaths: delPaths, pipelineId: 'default', graph: delGraph, settings });
    await delIn;
    await delRunner.cancelActiveRunsForScopeAndWait(delPaths.slug);
    fs.rmSync(delPaths.root, { recursive: true, force: true });
    await delRun.promise;
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(fs.existsSync(delPaths.root), false, 'Deleted project directory must never be resurrected by winding-down run');
  } finally {
    releaseSlow?.();
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});

test('13. Offline fallback cache isolation (TTS & AI Image), cross-pipeline timeline in storyboardPlan & RenderJobManager scoping', async () => {
  const wsDir = makeTempDir('coodance-test-cache-');
  const settings = makeOfflineSettings(wsDir);
  const runner = new PipelineRunner(defaultModuleRegistry);

  try {
    const paths = await initProject(wsDir, 'cache-iso', { templateId: 'blank' });
    const { pipelinePaths, scopedPaths } = scopePathsToPipeline(paths, 'default');
    fs.mkdirSync(path.dirname(pipelinePaths.scriptFile), { recursive: true });
    fs.writeFileSync(pipelinePaths.scriptFile, '测试缓存隔离的语音句子。\n', 'utf8');

    // 13a. Running TTS with provider='doubao' and NO keys falls back to local & caches under 'local' hash, NOT 'doubao' hash
    const tlFallback = await runTtsPipeline(scopedPaths, { provider: 'doubao', voice: 'zh_female_vv_uranus_bigtts' }, settings.ffmpeg);
    assert.equal(tlFallback.provider, 'local');
    const doubaoHash = computeSentenceHash({
      provider: 'doubao',
      voice: 'zh_female_vv_uranus_bigtts',
      text: '测试缓存隔离的语音句子。',
      resourceId: 'seed-tts-2.0',
    });
    const localHash = computeSentenceHash({
      provider: 'local',
      voice: 'zh_female_vv_uranus_bigtts',
      text: '测试缓存隔离的语音句子。',
    });
    assert.equal(fs.existsSync(path.join(paths.ttsCacheDir, `${doubaoHash}.wav`)), false, 'Doubao cache must NOT be poisoned by local fallback');
    assert.equal(fs.existsSync(path.join(paths.ttsCacheDir, `${localHash}.wav`)), true, 'Local fallback should be cached under local hash');

    // 13b. Running AI Image with adapter='openai-compatible' and NO keys caches SVG under local-fallback,
    // and configuring a key later does NOT mistakenly hit the SVG fallback file
    const now = new Date().toISOString();
    const imgGraph = {
      id: 'default',
      name: 'Img Cache Iso',
      version: '2.0.0',
      createdAt: now,
      updatedAt: now,
      nodes: [
        { id: 'start', type: 'control.start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
        {
          id: 'img',
          type: 'media.ai-image',
          label: 'Img',
          position: { x: 200, y: 0 },
          config: { promptTemplate: 'futuristic skyline', adapter: 'openai-compatible', reuseCached: true },
        },
      ],
      edges: [{ id: 'e1', source: 'start', target: 'img' }],
    };
    savePipelineGraph(paths, 'default', imgGraph);
    const imgRun1 = await runner.startRun({ projectPaths: paths, pipelineId: 'default', graph: imgGraph, settings }).promise;
    assert.equal(imgRun1.status, 'succeeded');
    assert.equal(imgRun1.nodeStates.img.outputs.isFallback, true);
    assert.equal(imgRun1.nodeStates.img.outputs.adapterUsed, 'local-fallback');
    const svgRel = imgRun1.nodeStates.img.outputs.relativePath;
    assert.ok(svgRel.endsWith('.svg'));

    // Now configure an invalid local endpoint with a real key: must attempt API (fail with fetch error) instead of returning cached SVG!
    const paidSettings = structuredClone(settings);
    paidSettings.aiMedia.image.openai.apiKey = 'sk-dummy-key';
    paidSettings.aiMedia.image.openai.baseUrl = 'http://127.0.0.1:1/v1';
    const imgRun2 = await runner.startRun({
      projectPaths: paths,
      pipelineId: 'default',
      graph: imgGraph,
      settings: paidSettings,
    }).promise;
    assert.equal(imgRun2.status, 'failed', 'With API key configured, AI Image must NOT return poisoned SVG cache');

    // 13b-2. Same cache isolation for media.ai-video (volc-ark without creds -> local-fallback hash; adding creds later must NOT hit fallback MP4)
    const vidGraph = {
      id: 'default',
      name: 'Vid Cache Iso',
      version: '2.0.0',
      createdAt: now,
      updatedAt: now,
      nodes: [
        { id: 'start', type: 'control.start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
        {
          id: 'vid',
          type: 'media.ai-video',
          label: 'Vid',
          position: { x: 200, y: 0 },
          config: { promptTemplate: 'neon motion clip', adapter: 'volc-ark', durationSec: 2, reuseCached: true },
        },
      ],
      edges: [{ id: 'e1', source: 'start', target: 'vid' }],
    };
    savePipelineGraph(paths, 'default', vidGraph);
    const vidRun1 = await runner.startRun({ projectPaths: paths, pipelineId: 'default', graph: vidGraph, settings }).promise;
    assert.equal(vidRun1.status, 'succeeded', vidRun1.error);
    assert.equal(vidRun1.nodeStates.vid.outputs.isFallback, true);
    assert.equal(vidRun1.nodeStates.vid.outputs.adapterUsed, 'local-fallback');

    const paidVidSettings = structuredClone(settings);
    paidVidSettings.aiMedia.video.volcArk.apiKey = 'ark-dummy-key';
    paidVidSettings.aiMedia.video.volcArk.baseUrl = 'http://127.0.0.1:1/api/v3';
    const vidRun2 = await runner.startRun({
      projectPaths: paths,
      pipelineId: 'default',
      graph: vidGraph,
      settings: paidVidSettings,
    }).promise;
    assert.equal(vidRun2.status, 'failed', 'With Volc Ark key configured, AI Video must NOT return poisoned fallback MP4 cache');

    // 13c. Cross-pipeline AudioTimeline ({{pipeline.default.timeline}}) passed into storyboardPlanNode materializes audio_timeline.json
    createProjectPipeline(paths, { id: 'p_story', name: 'Story', blank: true });
    const storyGraph = {
      id: 'p_story',
      name: 'Story Cross Ref',
      version: '2.0.0',
      createdAt: now,
      updatedAt: now,
      nodes: [
        {
          id: 'start',
          type: 'control.start',
          label: 'Start',
          position: { x: 0, y: 0 },
          config: {},
        },
        {
          id: 'plan',
          type: 'editor.storyboard-plan',
          label: 'Plan',
          position: { x: 220, y: 0 },
          inputs: { timeline: '{{pipeline.default.timeline}}' },
          config: { mode: 'deterministic', overwriteExisting: true },
        },
      ],
      edges: [{ id: 'e1', source: 'start', target: 'plan' }],
    };
    savePipelineGraph(paths, 'p_story', storyGraph);
    const pStoryPaths = resolvePipelinePaths(paths, 'p_story');
    assert.equal(fs.existsSync(pStoryPaths.audioTimelineFile), false);
    const storyRun = await runner.startRun({
      projectPaths: paths,
      pipelineId: 'p_story',
      graph: storyGraph,
      settings,
    }).promise;
    assert.equal(storyRun.status, 'succeeded', storyRun.error);
    assert.equal(fs.existsSync(pStoryPaths.audioTimelineFile), true, 'Cross-pipeline timeline must be materialized to workspace');
    const materializedTl = JSON.parse(fs.readFileSync(pStoryPaths.audioTimelineFile, 'utf8'));
    assert.equal(materializedTl.totalDurationSec, tlFallback.totalDurationSec);

    // 13d. RenderJobManager.getJob must enforce projectSlug & pipelineId scoping on live jobs
    const jobMgr = new RenderJobManager();
    const fakeJob = {
      jobId: 'job-scope-1',
      projectSlug: 'proj-a',
      pipelineId: 'pipe-1',
      preset: 'draft',
      status: 'running',
      stage: 'rendering',
      progress: 0.5,
      message: 'test',
      createdAt: now,
      updatedAt: now,
      logs: [],
    };
    jobMgr.jobs.set(fakeJob.jobId, fakeJob);
    assert.ok(jobMgr.getJob('job-scope-1', { slug: 'proj-a', pipelineId: 'pipe-1', buildDir: wsDir }));
    assert.equal(jobMgr.getJob('job-scope-1', { slug: 'proj-b', pipelineId: 'pipe-1', buildDir: wsDir }), null);
    assert.equal(jobMgr.getJob('job-scope-1', { slug: 'proj-a', pipelineId: 'pipe-2', buildDir: wsDir }), null);
  } finally {
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});

test('14. Iterator child node state resets cleanly across runs without leaking stale outputs', async () => {
  const wsDir = makeTempDir('coodance-test-iter-stale-');
  const settings = makeOfflineSettings(wsDir);

  const customRegistry = new ModuleRegistry([
    ...BUILTIN_NODE_MODULES,
    {
      meta: {
        type: 'script.ai-gen',
        category: 'script',
        title: 'TagEmitter',
        titleEn: 'TagEmitter',
        description: '',
        descriptionEn: '',
        icon: 'Sparkles',
        accentColor: '#f59e0b',
        inputs: [],
        outputs: [{ key: 'tag', label: 'Tag', labelEn: 'Tag', type: 'string' }],
        configFields: [],
        defaultConfig: {},
      },
      async execute(ctx) {
        const prefix = String(ctx.node.config?.prefix || 'leaf');
        const val = ctx.interpolateText('{{item}}');
        return { outputs: { [prefix]: `${prefix}:${val}` }, summary: `${prefix}:${val}` };
      },
    },
  ]);

  const runner = new PipelineRunner(customRegistry);
  try {
    const paths = await initProject(wsDir, 'iter-stale', { templateId: 'blank' });
    const now = new Date().toISOString();
    const buildGraph = (disableFalseBranch = false) => ({
      id: 'default',
      name: 'Iter Stale Isolation',
      version: '2.0.0',
      createdAt: now,
      updatedAt: now,
      nodes: [
        { id: 'start', type: 'control.start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
        {
          id: 'iter',
          type: 'control.iterator',
          label: 'Iter',
          position: { x: 200, y: 0 },
          config: { itemsExpr: '{{trigger.items}}', concurrency: 1, errorStrategy: 'fail-fast' },
        },
        {
          id: 'c_cond',
          type: 'control.condition',
          label: 'Child Cond',
          parentId: 'iter',
          position: { x: 20, y: 60 },
          inputs: { value: '{{item}}' },
          config: {
            logicalOperator: 'and',
            rules: [{ id: 'r1', leftExpr: '{{value}}', operator: 'eq', rightValue: 'A', handle: 'true' }],
          },
        },
        {
          id: 'c_true',
          type: 'script.ai-gen',
          label: 'True Leaf',
          parentId: 'iter',
          position: { x: 200, y: 40 },
          config: { prefix: 'fromTrue' },
        },
        {
          id: 'c_false',
          type: 'script.ai-gen',
          label: 'False Leaf',
          parentId: 'iter',
          position: { x: 200, y: 120 },
          disabled: disableFalseBranch,
          config: { prefix: 'fromFalse' },
        },
      ],
      edges: [
        { id: 'e0', source: 'start', target: 'iter' },
        { id: 'e1', source: 'c_cond', sourceHandle: 'true', target: 'c_true' },
        { id: 'e2', source: 'c_cond', sourceHandle: 'false', target: 'c_false' },
      ],
    });

    const g1 = buildGraph(false);
    savePipelineGraph(paths, 'default', g1);

    // Run 1: item 'A' hits c_true, skips c_false
    const r1 = await runner.startRun({
      projectPaths: paths,
      pipelineId: 'default',
      graph: g1,
      settings,
      triggerInputs: { items: ['A'] },
    }).promise;
    assert.equal(r1.status, 'succeeded', r1.error);
    assert.equal(r1.nodeStates.c_true.status, 'succeeded');
    assert.equal(r1.nodeStates.c_false.status, 'skipped');
    assert.deepEqual(r1.nodeStates.iter.outputs.results, [{ fromTrue: 'fromTrue:A' }]);

    // Run 2: item 'B' hits c_false -> c_true MUST transition to 'skipped' and NEVER leak fromTrue into results
    const r2 = await runner.startRun({
      projectPaths: paths,
      pipelineId: 'default',
      graph: g1,
      settings,
      triggerInputs: { items: ['B'] },
    }).promise;
    assert.equal(r2.status, 'succeeded', r2.error);
    assert.equal(r2.nodeStates.c_true.status, 'skipped', 'Skipped child must transition to skipped, not retain stale succeeded');
    assert.equal(r2.nodeStates.c_true.outputs, undefined, 'Skipped child must not retain stale outputs');
    assert.equal(r2.nodeStates.c_false.status, 'succeeded');
    assert.deepEqual(r2.nodeStates.iter.outputs.results, [{ fromFalse: 'fromFalse:B' }]);

    // Run 3: disable c_false -> disabled child must transition to 'skipped' and not pollute results
    const gDisabled = buildGraph(true);
    savePipelineGraph(paths, 'default', gDisabled);
    const r3 = await runner.startRun({
      projectPaths: paths,
      pipelineId: 'default',
      graph: gDisabled,
      settings,
      triggerInputs: { items: ['B'] },
    }).promise;
    assert.equal(r3.status, 'succeeded', r3.error);
    assert.equal(r3.nodeStates.c_false.status, 'skipped');
    assert.deepEqual(r3.nodeStates.iter.outputs.results, [{}]);

    // Run 4: empty items -> child nodes must be reset to 'idle' (NOT remain stale 'succeeded')
    savePipelineGraph(paths, 'default', g1);
    const r4 = await runner.startRun({
      projectPaths: paths,
      pipelineId: 'default',
      graph: g1,
      settings,
      triggerInputs: { items: [] },
    }).promise;
    assert.equal(r4.status, 'succeeded', r4.error);
    assert.equal(r4.nodeStates.iter.outputs.count, 0);
    assert.equal(r4.nodeStates.c_cond.status, 'idle');
    assert.equal(r4.nodeStates.c_true.status, 'idle');
    assert.equal(r4.nodeStates.c_false.status, 'idle');
    assert.equal(r4.nodeStates.c_false.outputs, undefined);
  } finally {
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});

test('15. Iterator fail-fast with concurrency > 1 stops sibling workers and emits zero post-failure events', async () => {
  const wsDir = makeTempDir('coodance-test-iter-failfast-');
  const settings = makeOfflineSettings(wsDir);
  const startedItems = [];
  let siblingAborted = false;

  const customRegistry = new ModuleRegistry([
    ...BUILTIN_NODE_MODULES,
    {
      meta: {
        type: 'script.ai-gen',
        category: 'script',
        title: 'FailFastChild',
        titleEn: 'FailFastChild',
        description: '',
        descriptionEn: '',
        icon: 'Sparkles',
        accentColor: '#f59e0b',
        inputs: [],
        outputs: [{ key: 'val', label: 'Val', labelEn: 'Val', type: 'string' }],
        configFields: [],
        defaultConfig: {},
      },
      async execute(ctx) {
        const item = ctx.interpolateText('{{item}}');
        startedItems.push(item);
        if (item === 'fail-0') {
          await new Promise((r) => setTimeout(r, 15));
          throw new Error('Boom on fail-0');
        }
        if (ctx.node.config?.ignoreAbort) {
          await new Promise((r) => setTimeout(r, 70));
          return { outputs: { val: `late-${item}` } };
        }
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 200);
          ctx.abortSignal.addEventListener(
            'abort',
            () => {
              siblingAborted = true;
              clearTimeout(timer);
              reject(new Error('Aborted by sibling fail-fast'));
            },
            { once: true },
          );
        });
        return { outputs: { val: item } };
      },
    },
  ]);

  const runner = new PipelineRunner(customRegistry);
  try {
    const paths = await initProject(wsDir, 'iter-ff', { templateId: 'blank' });
    const now = new Date().toISOString();

    for (const ignoreAbort of [false, true]) {
      startedItems.length = 0;
      siblingAborted = false;
      const events = [];
      let failedEventIdx = -1;

      const graph = {
        id: 'default',
        name: `FailFast ignoreAbort=${ignoreAbort}`,
        version: '2.0.0',
        createdAt: now,
        updatedAt: now,
        nodes: [
          { id: 'start', type: 'control.start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
          {
            id: 'iter',
            type: 'control.iterator',
            label: 'Iter',
            position: { x: 200, y: 0 },
            config: {
              itemsExpr: '["fail-0","slow-1","never-2","never-3"]',
              concurrency: 2,
              errorStrategy: 'fail-fast',
            },
          },
          {
            id: 'child',
            type: 'script.ai-gen',
            label: 'Child',
            parentId: 'iter',
            position: { x: 20, y: 60 },
            config: { ignoreAbort },
          },
        ],
        edges: [{ id: 'e1', source: 'start', target: 'iter' }],
      };
      savePipelineGraph(paths, 'default', graph);

      const rec = await runner.startRun({
        projectPaths: paths,
        pipelineId: 'default',
        graph,
        settings,
        onEvent: (ev) => {
          events.push(ev);
          if (ev.type === 'run-failed') failedEventIdx = events.length - 1;
        },
      }).promise;

      // Wait briefly to confirm no runaway background worker fires after run termination
      await new Promise((r) => setTimeout(r, 120));

      assert.equal(rec.status, 'failed');
      assert.equal(rec.nodeStates.child.status, 'failed', 'Child node must stay failed, not overwritten by sibling');
      assert.equal(startedItems.includes('never-2'), false, 'Subsequent item never-2 must not be pulled after fail-fast');
      assert.equal(startedItems.includes('never-3'), false, 'Subsequent item never-3 must not be pulled after fail-fast');
      assert.ok(failedEventIdx >= 0, 'Expected run-failed event');
      assert.equal(
        events.length - 1,
        failedEventIdx,
        `No events may fire after run-failed (got extra: ${JSON.stringify(events.slice(failedEventIdx + 1))})`,
      );
      if (!ignoreAbort) {
        assert.equal(siblingAborted, true, 'Abort-aware sibling worker should be aborted immediately on fail-fast');
      }
    }
  } finally {
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});

test('16. Case-variant cross-pipeline self-reference and cycle detection cannot be bypassed', async () => {
  const wsDir = makeTempDir('coodance-test-case-ref-');
  try {
    const paths = await initProject(wsDir, 'case-ref', { templateId: 'blank' });
    const defaultPaths = resolvePipelinePaths(paths, 'default');
    fs.writeFileSync(defaultPaths.scriptFile, '主流水线秘密脚本\n', 'utf8');

    createProjectPipeline(paths, { id: 'master', name: 'Master', blank: true });
    const masterPaths = resolvePipelinePaths(paths, 'master');
    fs.writeFileSync(masterPaths.scriptFile, '来自 Master 的共享脚本\n', 'utf8');

    // 16a. Runtime variableResolver must block case-variant self-reference {{pipeline.Default.script}} inside 'default'
    const cache = new Map();
    const selfVal = resolveVariablePath('pipeline.Default.script', {
      nodeOutputs: {},
      triggerInputs: {},
      projectPaths: paths,
      currentPipelineId: 'default',
      externalPipelineOutputsCache: cache,
    });
    assert.equal(selfVal, undefined, 'Case-variant self-reference must resolve to undefined');

    // 16b. External pipeline cache must normalize keys ('Master' vs 'MASTER' share one cache entry)
    const ext1 = resolveVariablePath('pipeline.Master.script', {
      nodeOutputs: {},
      triggerInputs: {},
      projectPaths: paths,
      currentPipelineId: 'default',
      externalPipelineOutputsCache: cache,
    });
    const ext2 = resolveVariablePath('pipeline.MASTER.script', {
      nodeOutputs: {},
      triggerInputs: {},
      projectPaths: paths,
      currentPipelineId: 'default',
      externalPipelineOutputsCache: cache,
    });
    assert.ok(String(ext1).includes('来自 Master'));
    assert.equal(ext1, ext2);
    assert.equal(cache.size, 1, 'Case-variant external pipeline reads should share normalized cache key');

    // 16c. validatePipelineGraph catches case-variant self-reference and cross-pipeline cycle
    const now = new Date().toISOString();
    const selfCaseGraph = {
      id: 'default',
      name: 'Case Self Ref',
      version: '2.0.0',
      createdAt: now,
      updatedAt: now,
      nodes: [
        {
          id: 'start',
          type: 'control.start',
          label: 'Start',
          position: { x: 0, y: 0 },
          config: {
            variables: [{ key: 's', label: 'S', type: 'string', pipelineRef: '{{pipeline.Default.script}}' }],
          },
        },
      ],
      edges: [],
    };
    const vSelf = validatePipelineGraph(selfCaseGraph);
    assert.equal(vSelf.valid, false);
    assert.ok(vSelf.errors.some((e) => e.code === 'CROSS_PIPELINE_CYCLE'));

    const pipeA = {
      id: 'default',
      name: 'Default',
      version: '2.0.0',
      createdAt: now,
      updatedAt: now,
      nodes: [
        {
          id: 'start',
          type: 'control.start',
          label: 'Start',
          position: { x: 0, y: 0 },
          config: {
            variables: [{ key: 'b', label: 'B', type: 'string', pipelineRef: '{{pipeline.Pipe_B.script}}' }],
          },
        },
      ],
      edges: [],
    };
    const pipeB = {
      id: 'pipe_b',
      name: 'Pipe B',
      version: '2.0.0',
      createdAt: now,
      updatedAt: now,
      nodes: [
        {
          id: 'start',
          type: 'control.start',
          label: 'Start',
          position: { x: 0, y: 0 },
          config: {
            variables: [{ key: 'a', label: 'A', type: 'string', pipelineRef: '{{pipeline.DEFAULT.script}}' }],
          },
        },
      ],
      edges: [],
    };
    const vCycle = validatePipelineGraph(pipeA, defaultModuleRegistry, {
      siblingPipelines: { default: pipeA, pipe_b: pipeB },
    });
    assert.equal(vCycle.valid, false);
    assert.ok(vCycle.errors.some((e) => e.code === 'CROSS_PIPELINE_CYCLE'));
  } finally {
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});

test('17. Generic control-flow edges (Start & Condition) do not leak mismatched payloads into downstream ports', async () => {
  const wsDir = makeTempDir('coodance-test-edge-leak-');
  const settings = makeOfflineSettings(wsDir);
  const runner = new PipelineRunner(defaultModuleRegistry);

  try {
    const paths = await initProject(wsDir, 'edge-leak', { templateId: 'blank' });
    const pPaths = resolvePipelinePaths(paths, 'default');
    const now = new Date().toISOString();

    // 17a. Untyped edge start -> script_editor with empty script.txt MUST fail instead of overwriting script.txt with start.topic
    fs.writeFileSync(pPaths.scriptFile, '', 'utf8');
    const startToEditorGraph = {
      id: 'default',
      name: 'Start To ScriptEditor',
      version: '2.0.0',
      createdAt: now,
      updatedAt: now,
      nodes: [
        {
          id: 'start',
          type: 'control.start',
          label: 'Start',
          position: { x: 0, y: 0 },
          config: { topic: 'DO_NOT_LEAK_AS_SCRIPT' },
        },
        {
          id: 'script_editor',
          type: 'script.editor',
          label: 'Script Editor',
          position: { x: 260, y: 0 },
          config: { preferWorkspaceFile: false },
        },
      ],
      edges: [{ id: 'e1', source: 'start', target: 'script_editor' }],
    };
    savePipelineGraph(paths, 'default', startToEditorGraph);
    const rEmpty = await runner.startRun({
      projectPaths: paths,
      pipelineId: 'default',
      graph: startToEditorGraph,
      settings,
    }).promise;
    assert.equal(rEmpty.status, 'failed', 'Empty script.txt must fail instead of receiving start.topic');
    assert.match(rEmpty.error || '', /口播文案为空/);
    assert.equal(fs.readFileSync(pPaths.scriptFile, 'utf8'), '', 'script.txt must NOT be overwritten by start.topic');

    // 17b. Condition branch edge (sourceHandle: 'true', no targetHandle) must pass through srcOut.value (NOT boolean true)
    // and must NOT inject incompatible values into script.editor or control.end.video
    const condBranchGraph = {
      id: 'default',
      name: 'Condition Passthrough',
      version: '2.0.0',
      createdAt: now,
      updatedAt: now,
      nodes: [
        {
          id: 'start',
          type: 'control.start',
          label: 'Start',
          position: { x: 0, y: 0 },
          config: {
            topic: 'ignored',
            variables: [
              { key: 'score', label: 'Score', type: 'number', defaultValue: 42 },
              { key: 'realScript', label: 'Script', type: 'string', defaultValue: '条件透传的口播文案。\n' },
            ],
          },
        },
        {
          id: 'cond_num',
          type: 'control.condition',
          label: 'Check Score >= 10',
          position: { x: 220, y: 0 },
          inputs: { value: '{{start.score}}' },
          config: {
            logicalOperator: 'and',
            rules: [{ id: 'r1', leftExpr: '{{value}}', operator: 'gte', rightValue: '10', handle: 'true' }],
          },
        },
        {
          id: 'cond_chain',
          type: 'control.condition',
          label: 'Chained Score >= 40',
          position: { x: 460, y: 0 },
          config: {
            logicalOperator: 'and',
            rules: [{ id: 'r2', leftExpr: '{{value}}', operator: 'gte', rightValue: '40', handle: 'true' }],
          },
        },
        {
          id: 'cond_str',
          type: 'control.condition',
          label: 'Check Script Non-Empty',
          position: { x: 220, y: 160 },
          inputs: { value: '{{start.realScript}}' },
          config: {
            logicalOperator: 'and',
            rules: [{ id: 'r3', leftExpr: '{{value}}', operator: 'is_not_empty', handle: 'true' }],
          },
        },
        {
          id: 'editor_from_cond',
          type: 'script.editor',
          label: 'Editor From Cond',
          position: { x: 460, y: 160 },
          config: { preferWorkspaceFile: false },
        },
        {
          id: 'end',
          type: 'control.end',
          label: 'End',
          position: { x: 720, y: 80 },
          config: {},
        },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'cond_num' },
        { id: 'e2', source: 'cond_num', sourceHandle: 'true', target: 'cond_chain' },
        { id: 'e3', source: 'cond_chain', sourceHandle: 'true', target: 'end' },
        { id: 'e4', source: 'start', target: 'cond_str' },
        { id: 'e5', source: 'cond_str', sourceHandle: 'true', target: 'editor_from_cond' },
        { id: 'e6', source: 'editor_from_cond', target: 'end' },
      ],
    };
    savePipelineGraph(paths, 'default', condBranchGraph);
    const rCond = await runner.startRun({
      projectPaths: paths,
      pipelineId: 'default',
      graph: condBranchGraph,
      settings,
    }).promise;
    assert.equal(rCond.status, 'succeeded', rCond.error);
    assert.equal(rCond.nodeStates.cond_chain.inputs.value, 42, 'Chained condition must receive passthrough value 42, not boolean true');
    assert.equal(rCond.nodeStates.cond_chain.outputs.matched, true);
    assert.equal(rCond.nodeStates.editor_from_cond.outputs.script, '条件透传的口播文案。');
    assert.equal(rCond.nodeStates.end.inputs.video, undefined, 'Condition branch must NOT inject boolean or number into end.video');
  } finally {
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});

test('18. Empty-string numeric configs fall back cleanly & abort signals cancel Workshop/Video/Doubao/Edge TTS promptly', async () => {
  const wsDir = makeTempDir('coodance-test-num-abort-');
  const settings = makeOfflineSettings(wsDir);
  const runner = new PipelineRunner(defaultModuleRegistry);

  try {
    const paths = await initProject(wsDir, 'num-abort', { templateId: 'blank' });
    const pPaths = resolvePipelinePaths(paths, 'default');
    fs.writeFileSync(pPaths.scriptFile, '第一句口播。\n\n第二句口播。\n', 'utf8');
    const now = new Date().toISOString();

    // 18a. Iterator maxItems="" must fall back to 8 (not 0 unlimited!), and ScriptEditor pause "" / "bad" must fall back to settings defaults
    const numGraph = {
      id: 'default',
      name: 'Numeric Empty String Guards',
      version: '2.0.0',
      createdAt: now,
      updatedAt: now,
      nodes: [
        { id: 'start', type: 'control.start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
        {
          id: 'iter_empty_cfg',
          type: 'control.iterator',
          label: 'Iter Empty Cfg',
          position: { x: 220, y: 0 },
          config: {
            itemsExpr: '[1,2,3,4,5,6,7,8,9,10]',
            maxItems: '',
            concurrency: '',
          },
        },
        {
          id: 'script_empty_cfg',
          type: 'script.editor',
          label: 'Script Empty Cfg',
          position: { x: 220, y: 140 },
          config: {
            preferWorkspaceFile: true,
            sentencePauseMs: '',
            paragraphPauseMs: 'not-a-number',
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'iter_empty_cfg' },
        { id: 'e2', source: 'start', target: 'script_empty_cfg' },
      ],
    };
    savePipelineGraph(paths, 'default', numGraph);
    const rNum = await runner.startRun({
      projectPaths: paths,
      pipelineId: 'default',
      graph: numGraph,
      settings,
    }).promise;
    assert.equal(rNum.status, 'succeeded', rNum.error);
    assert.equal(rNum.nodeStates.iter_empty_cfg.outputs.count, 8, 'maxItems="" must fall back to 8, not 0 (unlimited)');
    const parsedSentences = rNum.nodeStates.script_empty_cfg.outputs.sentences;
    assert.equal(parsedSentences.length, 2);
    assert.equal(parsedSentences[0].pauseAfterMs, settings.tts.paragraphPauseMs, 'Invalid paragraphPauseMs must fall back to default (not NaN/0)');

    // 18b. assetWorkshopNode respects pre-aborted abortSignal
    const preAborted = new AbortController();
    preAborted.abort();
    const { scopedPaths } = scopePathsToPipeline(paths, 'default');
    await assert.rejects(
      () =>
        defaultModuleRegistry.require('media.asset-workshop').execute({
          projectSlug: paths.slug,
          pipelineId: 'default',
          runId: 'abort-workshop',
          graph: numGraph,
          node: { id: 'w', type: 'media.asset-workshop', label: 'W', position: { x: 0, y: 0 }, config: { lotties: ['pulse-ring'], sfxPresets: ['whoosh'] } },
          projectPaths: paths,
          pipelinePaths: pPaths,
          scopedPaths,
          settings,
          inputs: {},
          triggerInputs: {},
          abortSignal: preAborted.signal,
          resolveExpression: (e) => e,
          interpolateText: (t) => t,
          emitProgress: () => {},
        }),
      /cancelled/i,
    );

    // 18c. generateAiVideo checks abortSignal before local FFmpeg fallback & sends image/svg+xml for .svg reference images
    const fallbackOut = path.join(paths.aiVideosDir, 'should-not-exist.mp4');
    await assert.rejects(
      () =>
        generateAiVideo(
          settings,
          { prompt: 'aborted clip', adapter: 'local-fallback', durationSec: 2 },
          fallbackOut,
          undefined,
          preAborted.signal,
        ),
      /cancelled/i,
    );
    assert.equal(fs.existsSync(fallbackOut), false, 'Aborted fallback video must not invoke FFmpeg or write file');

    let capturedBody = null;
    const mockArkServer = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => {
        raw += chunk;
      });
      req.on('end', () => {
        try {
          capturedBody = JSON.parse(raw);
        } catch {
          capturedBody = raw;
        }
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'stop after inspect' }));
      });
    });
    await new Promise((resolve) => mockArkServer.listen(0, '127.0.0.1', resolve));
    try {
      const arkPort = mockArkServer.address().port;
      const svgRef = path.join(paths.aiImagesDir, 'ref.svg');
      fs.mkdirSync(paths.aiImagesDir, { recursive: true });
      fs.writeFileSync(svgRef, '<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8');
      const arkSettings = structuredClone(settings);
      arkSettings.aiMedia.video.volcArk.apiKey = 'test-key';
      arkSettings.aiMedia.video.volcArk.baseUrl = `http://127.0.0.1:${arkPort}/api/v3`;

      await assert.rejects(() =>
        generateAiVideo(
          arkSettings,
          { prompt: 'animate svg', adapter: 'volc-ark', referenceImagePath: svgRef },
          fallbackOut,
        ),
      );
      const imgEntry = capturedBody?.content?.find((c) => c.type === 'image_url');
      assert.ok(imgEntry?.image_url?.url?.startsWith('data:image/svg+xml;base64,'), `Expected image/svg+xml MIME, got: ${imgEntry?.image_url?.url}`);
    } finally {
      await new Promise((resolve) => mockArkServer.close(resolve));
    }

    // 18d. Doubao TTS abort propagation cancels hanging fetch promptly
    const hangServer = http.createServer((_req, _res) => {
      // Intentionally never respond so only abortSignal terminates the request
    });
    await new Promise((resolve) => hangServer.listen(0, '127.0.0.1', resolve));
    try {
      const hangPort = hangServer.address().port;
      const ac = new AbortController();
      setTimeout(() => ac.abort(), 50);
      const t0 = Date.now();
      await assert.rejects(() =>
        runTtsPipeline(
          scopedPaths,
          {
            provider: 'doubao',
            doubaoAppId: 'app-id',
            doubaoAccessToken: 'tok',
            doubaoEndpoint: `http://127.0.0.1:${hangPort}/api/v3/tts/unidirectional`,
            forceRegenerate: true,
          },
          settings.ffmpeg,
          undefined,
          ac.signal,
        ),
      );
      assert.ok(Date.now() - t0 < 2000, 'Doubao TTS abort should reject promptly instead of waiting for timeout');
    } finally {
      hangServer.closeAllConnections?.();
      await new Promise((resolve) => hangServer.close(resolve));
    }

    // 18e. synthesizeWithDoubao & synthesizeWithEdgeTts + runTtsPipeline(edge) abort cleanly without falling back to local
    await assert.rejects(
      () =>
        synthesizeWithDoubao({
          text: 'test',
          appId: 'a',
          accessToken: 't',
          abortSignal: preAborted.signal,
        }),
      /cancelled/i,
    );
    await assert.rejects(
      () => synthesizeWithEdgeTts('test', 'zh-CN-XiaoxiaoNeural', 1.0, 12000, preAborted.signal),
      /cancelled/i,
    );
    // In-flight abort while Edge TTS WebSocket is connecting must reject promptly without unhandled socket errors
    const edgeInFlightAc = new AbortController();
    setTimeout(() => edgeInFlightAc.abort(), 20);
    const tEdge = Date.now();
    await assert.rejects(
      () => synthesizeWithEdgeTts('test in-flight abort', 'zh-CN-XiaoxiaoNeural', 1.0, 12000, edgeInFlightAc.signal),
      /cancelled/i,
    );
    assert.ok(Date.now() - tEdge < 2000, 'In-flight Edge TTS abort must reject promptly');
    await assert.rejects(
      () =>
        runTtsPipeline(
          scopedPaths,
          { provider: 'edge', forceRegenerate: true },
          settings.ffmpeg,
          undefined,
          preAborted.signal,
        ),
      /cancelled/i,
    );
  } finally {
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});

test('19. Cross-pipeline artifact materialization in storyboardEdit & videoRender + Remotion Studio sibling voiceover sync', async () => {
  const wsDir = makeTempDir('coodance-test-xpipe-mat-');
  const remotionDir = makeTempDir('coodance-test-remotion-');
  const prevRemotionEnv = process.env.COODANCE_REMOTION_DIR;
  process.env.COODANCE_REMOTION_DIR = remotionDir;
  const settings = makeOfflineSettings(wsDir);
  const runner = new PipelineRunner(defaultModuleRegistry);

  try {
    fs.mkdirSync(path.join(remotionDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(remotionDir, 'src', 'registerRoot.ts'), '// test stub\n', 'utf8');

    const paths = await initProject(wsDir, 'xpipe-mat', { templateId: 'blank' });
    const { pipelinePaths: masterPaths, scopedPaths: masterScoped } = scopePathsToPipeline(paths, 'default');
    fs.writeFileSync(masterPaths.scriptFile, '# 开场\n这是主流程的配音台词。\n', 'utf8');
    const masterTl = await runTtsPipeline(masterScoped, { provider: 'local', voice: 'studio-warm-zh' }, settings.ffmpeg);
    assert.equal(masterTl.voiceoverFile, 'pipelines/default/workspace/build/voiceover.mp3');

    const masterPlan = {
      version: '1.0.0',
      theme: 'obsidian-studio',
      videoMeta: { title: '跨流水线素材测试', width: 1920, height: 1080, fps: 60 },
      subtitleStyle: { enabled: true, position: 'bottom', fontSize: 44, maxCharsPerLine: 22, highlightActive: true },
      chapters: [],
      scenes: [
        {
          id: 's1',
          type: 'title-card',
          label: '开场',
          startSec: 0,
          endSec: Number(masterTl.totalDurationSec.toFixed(2)) || 3,
          props: { heading: 'Hello Cross Pipeline' },
        },
      ],
      overlays: [],
      sfxEvents: [],
    };
    fs.writeFileSync(masterPaths.editPlanFile, JSON.stringify(masterPlan, null, 2), 'utf8');

    // Create sibling consumer pipeline and remove local edit_plan.json & audio_timeline.json
    createProjectPipeline(paths, { id: 'consumer', name: 'Consumer', blank: true });
    const { pipelinePaths: consumerPaths, scopedPaths: consumerScoped } = scopePathsToPipeline(paths, 'consumer');
    if (fs.existsSync(consumerPaths.editPlanFile)) fs.unlinkSync(consumerPaths.editPlanFile);
    if (fs.existsSync(consumerPaths.audioTimelineFile)) fs.unlinkSync(consumerPaths.audioTimelineFile);
    if (fs.existsSync(consumerPaths.voiceoverFile)) fs.unlinkSync(consumerPaths.voiceoverFile);

    const now = new Date().toISOString();
    const consumerGraph = {
      id: 'consumer',
      name: 'Consumer',
      version: '2.0.0',
      createdAt: now,
      updatedAt: now,
      nodes: [
        { id: 'start', type: 'control.start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
        {
          id: 'edit',
          type: 'editor.storyboard-edit',
          label: 'Edit',
          position: { x: 240, y: 0 },
          inputs: {
            editPlan: '{{pipeline.default.editPlan}}',
            timeline: '{{pipeline.default.timeline}}',
          },
          config: { strictValidation: true, autoSyncRemotion: true },
        },
      ],
      edges: [{ id: 'e1', source: 'start', target: 'edit' }],
    };
    savePipelineGraph(paths, 'consumer', consumerGraph);

    // 19a. storyboardEditNode materializes BOTH edit_plan.json and audio_timeline.json + syncs sibling voiceover.mp3
    const rEdit = await runner.startRun({
      projectPaths: paths,
      pipelineId: 'consumer',
      graph: consumerGraph,
      settings,
      siblingPipelines: getProjectAllPipelineGraphs(paths),
    }).promise;
    assert.equal(rEdit.status, 'succeeded', rEdit.error);
    assert.equal(fs.existsSync(consumerPaths.editPlanFile), true, 'storyboardEditNode must materialize edit_plan.json');
    assert.equal(fs.existsSync(consumerPaths.audioTimelineFile), true, 'storyboardEditNode must materialize audio_timeline.json');
    assert.equal(fs.existsSync(consumerPaths.voiceoverFile), false, 'Consumer pipeline has no local voiceover.mp3');

    // Verify syncProjectForRemotionStudio copied master's voiceover.mp3 via timeline.voiceoverFile!
    const syncedVoicePath = path.join(remotionDir, 'public', 'project', 'pipelines', 'default', 'workspace', 'build', 'voiceover.mp3');
    assert.equal(fs.existsSync(syncedVoicePath), true, 'Remotion Studio sync must copy sibling pipeline voiceover via timeline.voiceoverFile');

    // Direct call verification too
    const directSync = syncProjectForRemotionStudio(consumerScoped);
    assert.ok(fs.existsSync(directSync.syncedJsonPath));
    assert.equal(fs.existsSync(syncedVoicePath), true);

    // 19b. videoRenderNode materializes incoming editPlan & timeline when local files are absent (verified before Chromium render via pre-aborted slot)
    fs.unlinkSync(consumerPaths.editPlanFile);
    fs.unlinkSync(consumerPaths.audioTimelineFile);
    const ac = new AbortController();
    ac.abort();
    await assert.rejects(
      () =>
        defaultModuleRegistry.require('editor.video-render').execute({
          projectSlug: paths.slug,
          pipelineId: 'consumer',
          runId: 'render-mat',
          graph: consumerGraph,
          node: { id: 'render', type: 'editor.video-render', label: 'Render', position: { x: 400, y: 0 }, config: { preset: 'draft' } },
          projectPaths: paths,
          pipelinePaths: consumerPaths,
          scopedPaths: consumerScoped,
          settings,
          inputs: { editPlan: masterPlan, timeline: masterTl },
          triggerInputs: {},
          abortSignal: ac.signal,
          resolveExpression: (e) => e,
          interpolateText: (t) => t,
          emitProgress: () => {},
        }),
      /cancelled/i,
      'Should validate & materialize inputs then stop cleanly on aborted render slot',
    );
    assert.equal(fs.existsSync(consumerPaths.editPlanFile), true, 'videoRenderNode must materialize edit_plan.json from ctx.inputs.editPlan');
    assert.equal(fs.existsSync(consumerPaths.audioTimelineFile), true, 'videoRenderNode must materialize audio_timeline.json from ctx.inputs.timeline');
  } finally {
    if (prevRemotionEnv === undefined) delete process.env.COODANCE_REMOTION_DIR;
    else process.env.COODANCE_REMOTION_DIR = prevRemotionEnv;
    fs.rmSync(wsDir, { recursive: true, force: true });
    fs.rmSync(remotionDir, { recursive: true, force: true });
  }
});

test('20. Disk-paused cancelRun superseding guard, syncStateToDisk root guard, atomic stateStore & template validation', async () => {
  const wsDir = makeTempDir('coodance-test-persist-');
  const tplDir = makeTempDir('coodance-test-tpl-val-');
  const prevTpl = process.env.COODANCE_TEMPLATES_DIR;
  process.env.COODANCE_TEMPLATES_DIR = tplDir;
  const settings = makeOfflineSettings(wsDir);
  const runner = new PipelineRunner(defaultModuleRegistry);

  try {
    const paths = await initProject(wsDir, 'persist-guards', { templateId: 'blank' });
    const pPaths = resolvePipelinePaths(paths, 'default');
    const now = new Date().toISOString();

    // 20a. Superseding run must NOT be clobbered when cancelling an older disk-paused run,
    // and both 'waiting_review' & 'running' nodeStates in the cancelled run record must become 'cancelled'
    const pauseGraph = {
      id: 'default',
      name: 'Pause Guard',
      version: '2.0.0',
      createdAt: now,
      updatedAt: now,
      nodes: [
        { id: 'start', type: 'control.start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
        {
          id: 'end',
          type: 'control.end',
          label: 'End',
          position: { x: 240, y: 0 },
          config: {},
          reviewBreakpoint: { pauseBefore: true },
        },
      ],
      edges: [{ id: 'e1', source: 'start', target: 'end' }],
    };
    savePipelineGraph(paths, 'default', pauseGraph);
    const pausedRun = await runner.startRun({
      projectPaths: paths,
      pipelineId: 'default',
      graph: pauseGraph,
      settings,
    }).promise;
    assert.equal(pausedRun.status, 'waiting_review');

    // Inject a lingering 'running' node state into pausedRun's record on disk to verify it also transitions
    const diskRec = loadPipelineRunRecord(pPaths, pausedRun.runId);
    diskRec.nodeStates.stray_running = { nodeId: 'stray_running', status: 'running' };
    savePipelineRunRecord(pPaths, diskRec);

    // Start Run 2 without pauseBefore and let it succeed (superseding pausedRun in state.json)
    const cleanGraph = {
      ...pauseGraph,
      nodes: pauseGraph.nodes.map((n) => ({ ...n, reviewBreakpoint: undefined })),
    };
    savePipelineGraph(paths, 'default', cleanGraph);
    const newerRun = await runner.startRun({
      projectPaths: paths,
      pipelineId: 'default',
      graph: cleanGraph,
      settings,
    }).promise;
    assert.equal(newerRun.status, 'succeeded');

    // Now cancel old pausedRun -> must update pausedRun record, but MUST NOT clobber newerRun in state.json!
    assert.equal(runner.cancelRun(paths, 'default', pausedRun.runId), true);
    const cancelledOld = loadPipelineRunRecord(pPaths, pausedRun.runId);
    assert.equal(cancelledOld.status, 'cancelled');
    assert.equal(cancelledOld.nodeStates.end.status, 'cancelled');
    assert.equal(cancelledOld.nodeStates.stray_running.status, 'cancelled');

    const latestState = loadPipelineState(pPaths);
    assert.equal(latestState.status, 'succeeded', 'Cancelling superseded run must not overwrite newer state.json status');
    assert.equal(latestState.lastRunId, newerRun.runId);

    // 20b. Atomic stateStore writes leave zero stray .tmp files
    savePipelineState(pPaths, latestState);
    const rootFiles = fs.readdirSync(pPaths.root);
    const runFiles = fs.readdirSync(pPaths.runsDir);
    assert.equal(rootFiles.some((f) => f.includes('.tmp')), false, 'No temp files should remain in pipeline root');
    assert.equal(runFiles.some((f) => f.includes('.tmp')), false, 'No temp files should remain in runs dir');

    // 20c. syncStateToDisk persists cancelled state when pipelinePaths.root exists (even without pipeline.json),
    // and skips recreating pipelinePaths.root if it was deleted while aborting
    const adhocPaths = resolvePipelinePaths(paths, 'adhoc-no-json');
    fs.mkdirSync(adhocPaths.root, { recursive: true });
    const ac1 = new AbortController();
    ac1.abort();
    const adhocGraph = {
      id: 'adhoc-no-json',
      name: 'Adhoc',
      version: '2.0.0',
      createdAt: now,
      updatedAt: now,
      nodes: [{ id: 'start', type: 'control.start', label: 'Start', position: { x: 0, y: 0 }, config: {} }],
      edges: [],
    };
    const adhocRec = await executePipelineDag({
      projectPaths: paths,
      pipelineId: 'adhoc-no-json',
      graph: adhocGraph,
      settings,
      runId: 'adhoc-run-1',
      mode: 'full',
      abortSignal: ac1.signal,
    });
    assert.equal(adhocRec.status, 'cancelled');
    assert.equal(fs.existsSync(adhocPaths.stateFile), true, 'state.json should persist when pipelinePaths.root exists');

    // If pipelinePaths.root is deleted, aborted run must NOT resurrect it
    fs.rmSync(adhocPaths.root, { recursive: true, force: true });
    await executePipelineDag({
      projectPaths: paths,
      pipelineId: 'adhoc-no-json',
      graph: adhocGraph,
      settings,
      runId: 'adhoc-run-2',
      mode: 'full',
      abortSignal: ac1.signal,
    });
    assert.equal(fs.existsSync(adhocPaths.root), false, 'Deleted pipelinePaths.root must NOT be resurrected on abort');

    // 20d. instantiateGraphFromTemplate handles missing node.config without crashing
    const sparseTpl = {
      id: 'sparse-tpl',
      name: 'Sparse',
      nameEn: 'Sparse',
      description: '',
      descriptionEn: '',
      category: 'custom',
      tags: [],
      icon: 'Workflow',
      version: '2.0.0',
      createdAt: now,
      updatedAt: now,
      graph: {
        name: 'Sparse',
        version: '2.0.0',
        nodes: [
          { id: 'start', type: 'control.start', label: 'Start', position: { x: 0, y: 0 } },
          { id: 'plan', type: 'editor.storyboard-plan', label: 'Plan', position: { x: 200, y: 0 } },
        ],
        edges: [{ id: 'e1', source: 'start', target: 'plan' }],
      },
    };
    const inst = instantiateGraphFromTemplate(sparseTpl, 'sparse-pipe', {
      topic: 'Safe Topic',
      theme: 'cyber-emerald',
    });
    assert.equal(inst.nodes[0].config.topic, 'Safe Topic');
    assert.equal(inst.nodes[0].config.theme, 'cyber-emerald');
    assert.equal(inst.nodes[1].config.theme, 'cyber-emerald');

    // 20e. saveCustomTemplate rejects invalid graphs (cycle / unknown node type)
    assert.throws(
      () =>
        saveCustomTemplate({
          name: 'Invalid Cyclic Template',
          graph: {
            name: 'Invalid Cyclic Template',
            version: '2.0.0',
            nodes: [
              { id: 'a', type: 'script.editor', label: 'A', position: { x: 0, y: 0 }, config: {} },
              { id: 'b', type: 'voice.tts', label: 'B', position: { x: 200, y: 0 }, config: {} },
            ],
            edges: [
              { id: 'e1', source: 'a', target: 'b' },
              { id: 'e2', source: 'b', target: 'a' },
            ],
          },
        }),
      /validation failed/i,
    );
    assert.equal(fs.readdirSync(tplDir).length, 0, 'Invalid template must not be written to disk');
  } finally {
    if (prevTpl === undefined) delete process.env.COODANCE_TEMPLATES_DIR;
    else process.env.COODANCE_TEMPLATES_DIR = prevTpl;
    fs.rmSync(wsDir, { recursive: true, force: true });
    fs.rmSync(tplDir, { recursive: true, force: true });
  }
});

test('21. Iterator parallel child nodes settle cleanly on fail-fast & skip-failed without stuck running states or post-completion events', async () => {
  const wsDir = makeTempDir('coodance-test-iter-parallel-');
  const settings = makeOfflineSettings(wsDir);

  let releaseSlowWorker1;
  let markWorker2InC1;
  const worker2InC1 = new Promise((r) => {
    markWorker2InC1 = r;
  });

  const customRegistry = new ModuleRegistry([
    ...BUILTIN_NODE_MODULES,
    {
      meta: {
        type: 'script.ai-gen',
        category: 'script',
        title: 'ParallelChild',
        titleEn: 'ParallelChild',
        description: '',
        descriptionEn: '',
        icon: 'Sparkles',
        accentColor: '#f59e0b',
        inputs: [],
        outputs: [{ key: 'v', label: 'V', labelEn: 'V', type: 'string' }],
        configFields: [],
        defaultConfig: {},
      },
      async execute(ctx) {
        const role = ctx.node.config?.role;
        const item = ctx.interpolateText('{{item}}');
        if (role === 'fail') {
          await new Promise((r) => setTimeout(r, 15));
          throw new Error('parallel-child-boom');
        }
        if (role === 'slow-nonabort') {
          await new Promise((r) => setTimeout(r, 85));
          return { outputs: { v: 'late-ok' } };
        }
        if (role === 'seq-c0') {
          if (item === 'slow') {
            await new Promise((r) => setTimeout(r, 20));
          }
          return { outputs: { v: `c0-${item}` } };
        }
        if (role === 'seq-c1') {
          if (item === 'fast') {
            return { outputs: { v: 'c1-fast' } };
          }
          markWorker2InC1?.();
          await new Promise((resolve, reject) => {
            const t = setTimeout(resolve, 400);
            ctx.abortSignal.addEventListener(
              'abort',
              () => {
                clearTimeout(t);
                reject(new Error('c1-aborted'));
              },
              { once: true },
            );
          });
          return { outputs: { v: 'c1-slow' } };
        }
        if (role === 'seq-c2') {
          await worker2InC1;
          throw new Error('c2-boom-while-c1-running');
        }
        return { outputs: { v: 'ok' } };
      },
    },
  ]);

  const runner = new PipelineRunner(customRegistry);
  try {
    const paths = await initProject(wsDir, 'iter-parallel', { templateId: 'blank' });
    const now = new Date().toISOString();

    // 21a. Parallel children inside Iterator under fail-fast: c_slow must settle & become 'cancelled' (NOT stuck 'running') and emit zero events after run-failed
    const gFailFast = {
      id: 'default',
      name: 'Parallel FailFast',
      version: '2.0.0',
      createdAt: now,
      updatedAt: now,
      nodes: [
        { id: 'start', type: 'control.start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
        {
          id: 'iter',
          type: 'control.iterator',
          label: 'Iter',
          position: { x: 180, y: 0 },
          config: { itemsExpr: '["x"]', concurrency: 1, errorStrategy: 'fail-fast' },
        },
        { id: 'c_fail', type: 'script.ai-gen', label: 'CFail', parentId: 'iter', position: { x: 20, y: 50 }, config: { role: 'fail' } },
        { id: 'c_slow', type: 'script.ai-gen', label: 'CSlow', parentId: 'iter', position: { x: 20, y: 120 }, config: { role: 'slow-nonabort' } },
      ],
      edges: [{ id: 'e1', source: 'start', target: 'iter' }],
    };
    savePipelineGraph(paths, 'default', gFailFast);
    const eventsA = [];
    const rA = await runner.startRun({
      projectPaths: paths,
      pipelineId: 'default',
      graph: gFailFast,
      settings,
      onEvent: (ev) => eventsA.push(ev),
    }).promise;
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(rA.status, 'failed');
    assert.equal(rA.nodeStates.c_fail.status, 'failed');
    assert.equal(rA.nodeStates.c_slow.status, 'cancelled', 'Aborted parallel sibling must transition to cancelled, not remain running');
    const failedIdx = eventsA.findIndex((e) => e.type === 'run-failed');
    assert.ok(failedIdx >= 0);
    assert.equal(eventsA.length - 1, failedIdx, 'Zero events may fire after run-failed');

    // 21b. Parallel children inside Iterator under skip-failed: c_slow must settle before run-completed (zero late node-succeeded events!)
    const gSkip = {
      ...gFailFast,
      nodes: gFailFast.nodes.map((n) =>
        n.id === 'iter' ? { ...n, config: { ...n.config, errorStrategy: 'skip-failed' } } : n,
      ),
    };
    savePipelineGraph(paths, 'default', gSkip);
    const eventsB = [];
    const rB = await runner.startRun({
      projectPaths: paths,
      pipelineId: 'default',
      graph: gSkip,
      settings,
      onEvent: (ev) => eventsB.push(ev),
    }).promise;
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(rB.status, 'succeeded');
    assert.equal(rB.nodeStates.c_fail.status, 'failed');
    assert.equal(rB.nodeStates.c_slow.status, 'cancelled', 'Parallel sibling of failed skip-failed item must not stay running or overwrite as succeeded');
    const completedIdx = eventsB.findIndex((e) => e.type === 'run-completed');
    assert.ok(completedIdx >= 0);
    assert.equal(eventsB.length - 1, completedIdx, 'Zero events may fire after run-completed');

    // 21c. Sequential c1 -> c2 with concurrency=2 under fail-fast: worker 2 running c1 while worker 1 fails c2 must NOT leave c1 stuck in 'running'
    const gSeq = {
      id: 'default',
      name: 'Seq Conc2 FailFast',
      version: '2.0.0',
      createdAt: now,
      updatedAt: now,
      nodes: [
        { id: 'start', type: 'control.start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
        {
          id: 'iter',
          type: 'control.iterator',
          label: 'Iter',
          position: { x: 180, y: 0 },
          config: { itemsExpr: '["fast","slow"]', concurrency: 2, errorStrategy: 'fail-fast' },
        },
        { id: 'c0', type: 'script.ai-gen', label: 'C0', parentId: 'iter', position: { x: 20, y: 50 }, config: { role: 'seq-c0' } },
        { id: 'c1', type: 'script.ai-gen', label: 'C1', parentId: 'iter', position: { x: 140, y: 50 }, config: { role: 'seq-c1' } },
        { id: 'c2', type: 'script.ai-gen', label: 'C2', parentId: 'iter', position: { x: 260, y: 50 }, config: { role: 'seq-c2' } },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'iter' },
        { id: 'e2', source: 'c0', target: 'c1' },
        { id: 'e3', source: 'c1', target: 'c2' },
      ],
    };
    savePipelineGraph(paths, 'default', gSeq);
    const rC = await runner.startRun({
      projectPaths: paths,
      pipelineId: 'default',
      graph: gSeq,
      settings,
    }).promise;
    assert.equal(rC.status, 'failed');
    assert.equal(rC.nodeStates.c2.status, 'failed');
    assert.notEqual(rC.nodeStates.c1.status, 'running', 'Worker 2 aborted child c1 must never remain stuck in running');
    assert.equal(rC.nodeStates.c1.status, 'cancelled');
  } finally {
    releaseSlowWorker1?.();
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});

test('22. Double-dot cross-pipeline ref parity, mismatched graph.id guard, whitespace/boolean numeric guards, inspectProjectAssets abort & snapshot security', async () => {
  const wsDir = makeTempDir('coodance-test-hardening-');
  const settings = makeOfflineSettings(wsDir);
  const runner = new PipelineRunner(defaultModuleRegistry);

  try {
    const paths = await initProject(wsDir, 'hardening', { templateId: 'blank' });
    const now = new Date().toISOString();

    // 22a. Double-dot {{pipeline..Default.script}} MUST be extracted and blocked just like {{pipeline.Default.script}}
    const doubleDotGraph = {
      id: 'default',
      name: 'DoubleDot',
      version: '2.0.0',
      createdAt: now,
      updatedAt: now,
      nodes: [
        {
          id: 'start',
          type: 'control.start',
          label: 'Start',
          position: { x: 0, y: 0 },
          config: { topic: '{{pipeline..Default.script}}' },
        },
      ],
      edges: [],
    };
    assert.deepEqual(extractReferencedPipelines(doubleDotGraph), ['default']);
    const vDouble = validatePipelineGraph(doubleDotGraph);
    assert.equal(vDouble.valid, false);
    assert.ok(vDouble.errors.some((e) => e.code === 'CROSS_PIPELINE_CYCLE'));

    // 22b. Mismatched graph.id passed into startRun cannot bypass self-reference validation
    const spoofedGraph = { ...doubleDotGraph, id: 'other-id' };
    assert.throws(
      () =>
        runner.startRun({
          projectPaths: paths,
          pipelineId: 'default',
          graph: spoofedGraph,
          settings,
        }),
      /CROSS_PIPELINE_CYCLE|cannot reference its own outputs/i,
    );

    // 22c. Whitespace & boolean numeric configs fall back cleanly across aiScriptGen, aiVideoGen, assetInspect & ttsPipeline
    const { pipelinePaths, scopedPaths } = scopePathsToPipeline(paths, 'default');
    const wsNumGraph = {
      id: 'default',
      name: 'Whitespace Numeric Guards',
      version: '2.0.0',
      createdAt: now,
      updatedAt: now,
      nodes: [
        { id: 'start', type: 'control.start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
        {
          id: 'ai_script',
          type: 'script.ai-gen',
          label: 'AI Script',
          position: { x: 200, y: 0 },
          config: { targetDurationSec: '   ', writeToWorkspace: true },
        },
        {
          id: 'inspect',
          type: 'media.asset-inspect',
          label: 'Inspect',
          position: { x: 200, y: 120 },
          config: { thumbsPerVideo: '   ', thumbWidth: false },
        },
        {
          id: 'vid',
          type: 'media.ai-video',
          label: 'Vid',
          position: { x: 420, y: 0 },
          config: { promptTemplate: 'whitespace dur test', adapter: 'local-fallback', durationSec: '   ', reuseCached: false },
        },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'ai_script' },
        { id: 'e2', source: 'start', target: 'inspect' },
        { id: 'e3', source: 'start', target: 'vid' },
      ],
    };
    savePipelineGraph(paths, 'default', wsNumGraph);
    const rWsNum = await runner.startRun({
      projectPaths: paths,
      pipelineId: 'default',
      graph: wsNumGraph,
      settings,
    }).promise;
    assert.equal(rWsNum.status, 'succeeded', rWsNum.error);
    assert.equal(rWsNum.nodeStates.vid.outputs.durationSec >= 4.5, true, 'durationSec="   " must fall back to 5s, not 2s');

    // Negative sentencePauseMs / paragraphPauseMs in runTtsPipeline must clamp to >= 0
    fs.writeFileSync(pipelinePaths.scriptFile, '第一句。\n\n第二句。\n', 'utf8');
    const tlClamp = await runTtsPipeline(
      scopedPaths,
      { provider: 'local', sentencePauseMs: -500, paragraphPauseMs: -999 },
      settings.ffmpeg,
    );
    assert.equal(tlClamp.sentences[0].pauseAfterMs >= 0, true);

    // 22d. inspectProjectAssets respects abortSignal cleanly
    const preAborted = new AbortController();
    preAborted.abort();
    await assert.rejects(
      () => inspectProjectAssets(paths, { thumbsPerVideo: 4 }, settings.ffmpeg, undefined, preAborted.signal),
      /cancelled/i,
    );

    // 22e. Snapshot security: rejects flag-injected tags & path-traversal filePath; snapshotTagExists works accurately
    const snap = await createProjectSnapshot(paths, 'Security check snap');
    assert.equal(await snapshotTagExists(paths, snap.tag), true);
    assert.equal(await snapshotTagExists(paths, 'snap-nonexistent-999999'), false);
    await assert.rejects(() => getSnapshotDiff(paths, '--cached'), /invalid snapshot tag/i);
    await assert.rejects(() => restoreProjectSnapshot(paths, '--all'), /invalid snapshot tag/i);
    await assert.rejects(
      () => restoreProjectSnapshot(paths, snap.tag, '../outside-secret.txt'),
      /unsafe|outside project root/i,
    );
  } finally {
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});

test('23. Fresh consumer cross-pipeline editPlan materialization, strict validation before disk write, Studio sync normalization & template edge cases', async () => {
  const wsDir = makeTempDir('coodance-test-xpipe-fresh-');
  const remotionDir = makeTempDir('coodance-test-remotion2-');
  const tplDir = makeTempDir('coodance-test-tpl2-');
  const prevRemotionEnv = process.env.COODANCE_REMOTION_DIR;
  const prevTplEnv = process.env.COODANCE_TEMPLATES_DIR;
  process.env.COODANCE_REMOTION_DIR = remotionDir;
  process.env.COODANCE_TEMPLATES_DIR = tplDir;
  const settings = makeOfflineSettings(wsDir);
  const runner = new PipelineRunner(defaultModuleRegistry);

  try {
    fs.mkdirSync(path.join(remotionDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(remotionDir, 'src', 'registerRoot.ts'), '// stub\n', 'utf8');

    const paths = await initProject(wsDir, 'xpipe-fresh', { templateId: 'blank' });
    const { pipelinePaths: masterPaths, scopedPaths: masterScoped } = scopePathsToPipeline(paths, 'default');
    fs.writeFileSync(masterPaths.scriptFile, '第一句主流程配音。\n第二句主流程配音。\n', 'utf8');
    const masterTl = await runTtsPipeline(masterScoped, { provider: 'local', voice: 'studio-warm-zh' }, settings.ffmpeg);
    const masterPlan = {
      version: '1.0.0',
      theme: 'obsidian-studio',
      videoMeta: { title: 'MASTER_CROSS_PLAN', width: 1920, height: 1080, fps: 60 },
      subtitleStyle: { enabled: true, position: 'bottom', fontSize: 44, maxCharsPerLine: 22, highlightActive: true },
      chapters: [],
      scenes: [
        {
          id: 's1',
          type: 'title-card',
          label: 'Master',
          startSec: 0,
          endSec: Number(masterTl.totalDurationSec.toFixed(2)) || 3,
          props: { heading: 'MASTER_CROSS_PLAN' },
        },
      ],
      overlays: [],
      sfxEvents: [],
    };
    fs.writeFileSync(masterPaths.editPlanFile, JSON.stringify(masterPlan, null, 2), 'utf8');

    // 23a. Create fresh consumer pipeline WITHOUT deleting starter edit_plan.json -> explicit {{pipeline.default.editPlan}} MUST win!
    createProjectPipeline(paths, { id: 'consumer', name: 'Consumer', blank: true });
    const { pipelinePaths: consumerPaths, scopedPaths: consumerScoped } = scopePathsToPipeline(paths, 'consumer');
    assert.equal(fs.existsSync(consumerPaths.editPlanFile), true, 'createProjectPipeline creates a starter edit_plan.json');
    // Also plant a corrupted local audio_timeline.json to verify overwrite recovery
    fs.mkdirSync(path.dirname(consumerPaths.audioTimelineFile), { recursive: true });
    fs.writeFileSync(consumerPaths.audioTimelineFile, '{corrupted json', 'utf8');

    const now = new Date().toISOString();
    const consumerGraph = {
      id: 'consumer',
      name: 'Consumer',
      version: '2.0.0',
      createdAt: now,
      updatedAt: now,
      nodes: [
        { id: 'start', type: 'control.start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
        {
          id: 'edit',
          type: 'editor.storyboard-edit',
          label: 'Edit',
          position: { x: 240, y: 0 },
          inputs: {
            editPlan: '{{pipeline.default.editPlan}}',
            timeline: '{{pipeline.default.timeline}}',
          },
          config: { strictValidation: true, autoSyncRemotion: true },
        },
      ],
      edges: [{ id: 'e1', source: 'start', target: 'edit' }],
    };
    savePipelineGraph(paths, 'consumer', consumerGraph);
    const rEdit = await runner.startRun({
      projectPaths: paths,
      pipelineId: 'consumer',
      graph: consumerGraph,
      settings,
      siblingPipelines: getProjectAllPipelineGraphs(paths),
    }).promise;
    assert.equal(rEdit.status, 'succeeded', rEdit.error);
    assert.equal(rEdit.nodeStates.edit.outputs.editPlan.videoMeta.title, 'MASTER_CROSS_PLAN');
    const syncedActive = JSON.parse(fs.readFileSync(path.join(remotionDir, 'public', 'project', 'active-project.json'), 'utf8'));
    assert.equal(syncedActive.timeline.voiceoverFile, 'pipelines/default/workspace/build/voiceover.mp3');

    // 23b. Invalid incoming editPlan in storyboardEditNode must fail strict validation WITHOUT writing invalid file to disk
    fs.unlinkSync(consumerPaths.editPlanFile);
    await assert.rejects(
      () =>
        defaultModuleRegistry.require('editor.storyboard-edit').execute({
          projectSlug: paths.slug,
          pipelineId: 'consumer',
          runId: 'invalid-plan-test',
          graph: consumerGraph,
          node: consumerGraph.nodes[1],
          projectPaths: paths,
          pipelinePaths: consumerPaths,
          scopedPaths: consumerScoped,
          settings,
          inputs: { editPlan: { invalid: true } },
          triggerInputs: {},
          abortSignal: new AbortController().signal,
          resolveExpression: (e) => e,
          interpolateText: (t) => t,
          emitProgress: () => {},
        }),
      /分镜强校验未通过/,
    );
    assert.equal(fs.existsSync(consumerPaths.editPlanFile), false, 'Invalid editPlan must NOT be persisted to disk before validation');

    // 23c. videoRenderNode with explicit {{pipeline.default.editPlan}} also supersedes starter edit_plan.json
    fs.writeFileSync(
      consumerPaths.editPlanFile,
      JSON.stringify({ ...masterPlan, videoMeta: { ...masterPlan.videoMeta, title: 'STARTER_OLD' } }),
      'utf8',
    );
    const ac = new AbortController();
    ac.abort();
    await assert.rejects(
      () =>
        defaultModuleRegistry.require('editor.video-render').execute({
          projectSlug: paths.slug,
          pipelineId: 'consumer',
          runId: 'render-xpipe',
          graph: consumerGraph,
          node: {
            id: 'render',
            type: 'editor.video-render',
            label: 'Render',
            position: { x: 400, y: 0 },
            inputs: { editPlan: '{{pipeline.default.editPlan}}', timeline: '{{pipeline.default.timeline}}' },
            config: { preset: 'draft' },
          },
          projectPaths: paths,
          pipelinePaths: consumerPaths,
          scopedPaths: consumerScoped,
          settings,
          inputs: { editPlan: masterPlan, timeline: masterTl },
          triggerInputs: {},
          abortSignal: ac.signal,
          resolveExpression: (e) => e,
          interpolateText: (t) => t,
          emitProgress: () => {},
        }),
      /cancelled/i,
    );
    const writtenRenderPlan = JSON.parse(fs.readFileSync(consumerPaths.editPlanFile, 'utf8'));
    assert.equal(writtenRenderPlan.videoMeta.title, 'MASTER_CROSS_PLAN');

    // 23d. saveCustomTemplate allows saving a graph without id whose template name equals a referenced pipeline ID,
    // and instantiateGraphFromTemplate handles non-object/array node.config safely
    const consumerTpl = saveCustomTemplate({
      name: 'default',
      graph: {
        name: 'Consumer Named Default',
        version: '2.0.0',
        nodes: [
          {
            id: 'start',
            type: 'control.start',
            label: 'Start',
            position: { x: 0, y: 0 },
            config: { topic: '{{pipeline.default.script}}' },
          },
        ],
        edges: [],
      },
    });
    assert.equal(consumerTpl.id, 'default');
    const instFromArrConfig = instantiateGraphFromTemplate(
      {
        ...consumerTpl,
        graph: {
          ...consumerTpl.graph,
          nodes: [{ id: 'start', type: 'control.start', label: 'Start', position: { x: 0, y: 0 }, config: [] }],
        },
      },
      'inst-arr',
      { topic: 'Recovered Topic', theme: 'ivory-editorial' },
    );
    assert.equal(instFromArrConfig.nodes[0].config.topic, 'Recovered Topic');
    assert.equal(instFromArrConfig.nodes[0].config.theme, 'ivory-editorial');
  } finally {
    if (prevRemotionEnv === undefined) delete process.env.COODANCE_REMOTION_DIR;
    else process.env.COODANCE_REMOTION_DIR = prevRemotionEnv;
    if (prevTplEnv === undefined) delete process.env.COODANCE_TEMPLATES_DIR;
    else process.env.COODANCE_TEMPLATES_DIR = prevTplEnv;
    fs.rmSync(wsDir, { recursive: true, force: true });
    fs.rmSync(remotionDir, { recursive: true, force: true });
    fs.rmSync(tplDir, { recursive: true, force: true });
  }
});
