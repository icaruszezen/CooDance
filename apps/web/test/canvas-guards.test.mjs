import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function loadCanvasGuardsModule() {
  const tsPath = path.resolve(__dirname, '../src/components/pipeline/canvasGuards.ts');
  const source = fs.readFileSync(tsPath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const dataUrl = `data:text/javascript;base64,${Buffer.from(transpiled.outputText, 'utf8').toString('base64')}`;
  return import(dataUrl);
}

test('Web UI guards: file-changed pipeline scoping, onConnect self-loop & cross-Iterator blocking, duplicate edge detection, persistGraph failure guard & concurrency parsing', async () => {
  const {
    shouldReloadWorkspaceForFileEvent,
    validateCanvasConnection,
    isDuplicateCanvasEdge,
    resolveNewCanvasEdge,
    parseSafeConcurrency,
    ensureGraphPersistedIfDirty,
  } = await loadCanvasGuardsModule();

  // 1. file-changed WS filtering must ignore sibling pipelines and other projects, while accepting active pipeline and project-level shared files
  assert.equal(
    shouldReloadWorkspaceForFileEvent(
      { projectSlug: 'proj-a', pipelineId: 'pipe-b', relativePath: 'pipelines/pipe-b/workspace/script.txt' },
      'proj-a',
      'default',
    ),
    false,
    'Sibling pipeline file change must NOT trigger active pipeline reload',
  );
  assert.equal(
    shouldReloadWorkspaceForFileEvent(
      { projectSlug: 'proj-a', pipelineId: 'default', relativePath: 'pipelines/default/workspace/script.txt' },
      'proj-a',
      'default',
    ),
    true,
    'Active pipeline file change must trigger reload',
  );
  assert.equal(
    shouldReloadWorkspaceForFileEvent(
      { projectSlug: 'proj-a', pipelineId: undefined, relativePath: 'build/assets_manifest.json' },
      'proj-a',
      'default',
    ),
    true,
    'Project-level shared asset change must trigger reload',
  );
  assert.equal(
    shouldReloadWorkspaceForFileEvent(
      { projectSlug: 'proj-b', pipelineId: 'default', relativePath: 'pipelines/default/workspace/script.txt' },
      'proj-a',
      'default',
    ),
    false,
    'Different project file change must NOT trigger reload',
  );

  // 2. validateCanvasConnection blocks self-loops and ALL cross-Iterator-boundary connections
  const nodes = [
    { id: 'start', type: 'control.start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
    { id: 'script', type: 'script.editor', label: 'Script', position: { x: 200, y: 0 }, config: {} },
    { id: 'iterA', type: 'control.iterator', label: 'Iter A', position: { x: 200, y: 200 }, config: {} },
    { id: 'childA1', type: 'media.ai-image', label: 'A1', parentId: 'iterA', position: { x: 10, y: 60 }, config: {} },
    { id: 'childA2', type: 'media.ai-video', label: 'A2', parentId: 'iterA', position: { x: 200, y: 60 }, config: {} },
    { id: 'iterB', type: 'control.iterator', label: 'Iter B', position: { x: 600, y: 200 }, config: {} },
    { id: 'childB1', type: 'media.ai-image', label: 'B1', parentId: 'iterB', position: { x: 10, y: 60 }, config: {} },
  ];

  assert.deepEqual(validateCanvasConnection(nodes, 'script', 'script'), { ok: false, reason: 'self-loop' });
  assert.deepEqual(validateCanvasConnection(nodes, 'start', 'childA1'), { ok: false, reason: 'cross-subflow' });
  assert.deepEqual(validateCanvasConnection(nodes, 'childA1', 'script'), { ok: false, reason: 'cross-subflow' });
  assert.deepEqual(validateCanvasConnection(nodes, 'iterA', 'childA1'), { ok: false, reason: 'cross-subflow' });
  assert.deepEqual(validateCanvasConnection(nodes, 'childA1', 'childB1'), { ok: false, reason: 'cross-subflow' });

  const validTop = validateCanvasConnection(nodes, 'start', 'script');
  assert.equal(validTop.ok, true);
  const validSameSubflow = validateCanvasConnection(nodes, 'childA1', 'childA2');
  assert.equal(validSameSubflow.ok, true);

  // 3. resolveNewCanvasEdge maps handles cleanly & blocks duplicate edges
  const catalog = {
    'control.start': { outputs: [{ key: 'topic', type: 'string' }], inputs: [] },
    'script.editor': { outputs: [{ key: 'script', type: 'script' }], inputs: [{ key: 'script', type: 'script' }] },
    'media.ai-image': { outputs: [{ key: 'asset', type: 'asset_ref' }], inputs: [{ key: 'prompt', type: 'string' }] },
    'media.ai-video': { outputs: [{ key: 'asset', type: 'asset_ref' }], inputs: [{ key: 'referenceImage', type: 'asset_ref' }] },
  };
  const edgeStartToScript = resolveNewCanvasEdge(nodes, [], catalog, { source: 'start', target: 'script' });
  assert.deepEqual(edgeStartToScript, {
    source: 'start',
    sourceHandle: undefined,
    target: 'script',
    targetHandle: undefined,
  });
  assert.equal(
    isDuplicateCanvasEdge([{ id: 'e1', ...edgeStartToScript }], edgeStartToScript),
    true,
  );
  assert.equal(
    resolveNewCanvasEdge(nodes, [{ id: 'e1', ...edgeStartToScript }], catalog, { source: 'start', target: 'script' }),
    null,
    'Duplicate connection must return null so canvas does not mark dirty',
  );
  const edgeSubflow = resolveNewCanvasEdge(nodes, [], catalog, { source: 'childA1', target: 'childA2' });
  assert.deepEqual(edgeSubflow, {
    source: 'childA1',
    sourceHandle: 'asset',
    target: 'childA2',
    targetHandle: 'referenceImage',
  });

  // 4. ensureGraphPersistedIfDirty halts caller when persistGraph fails (returns null)
  assert.equal(await ensureGraphPersistedIfDirty(false, async () => null), true);
  assert.equal(await ensureGraphPersistedIfDirty(true, async () => null), false);
  assert.equal(await ensureGraphPersistedIfDirty(true, async () => ({ id: 'default' })), true);

  // 5. parseSafeConcurrency handles empty string, whitespace, booleans, and out-of-range values
  assert.equal(parseSafeConcurrency(''), 2);
  assert.equal(parseSafeConcurrency('   '), 2);
  assert.equal(parseSafeConcurrency(false), 2);
  assert.equal(parseSafeConcurrency('bad'), 2);
  assert.equal(parseSafeConcurrency(0), 1);
  assert.equal(parseSafeConcurrency(99), 8);
  assert.equal(parseSafeConcurrency('4'), 4);
});
