import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { startStudioServer } from '../dist/app.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');

test('Server REST API + Multi-Pipeline + Templates + Streamable HTTP MCP 8-tool E2E', async () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coodance-server-e2e-'));
  const tplDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coodance-server-tpl-'));
  const prevTpl = process.env.COODANCE_TEMPLATES_DIR;
  process.env.COODANCE_TEMPLATES_DIR = tplDir;

  const srv = await startStudioServer({
    host: '127.0.0.1',
    port: 0,
    workspaceDirOverride: wsDir,
  });

  try {
    // 1. Health & Catalog & Templates
    const health = await (await fetch(`${srv.url}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.architecture, 'v2-modular-pipeline');

    const catalog = await (await fetch(`${srv.url}/api/modules/catalog`)).json();
    assert.equal(catalog.categories.length, 5);
    assert.equal(catalog.modules.length, 14);

    const tpls = await (await fetch(`${srv.url}/api/templates`)).json();
    assert.ok(tpls.templates.length >= 2);

    // 2. Create project with classic template
    const createRes = await fetch(`${srv.url}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'e2e-video',
        title: 'E2E 多流水线工程',
        templateId: 'classic-code-as-video',
      }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.equal(created.project.pipelineCount, 1);

    // 3. Add a SECOND pipeline from AI Topic template inside the SAME project
    const addPipeRes = await fetch(`${srv.url}/api/projects/e2e-video/pipelines`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'AI 衍生短视频流水线',
        templateId: 'ai-topic-to-video',
      }),
    });
    assert.equal(addPipeRes.status, 201);
    const addedPipe = await addPipeRes.json();
    assert.equal(addedPipe.project.pipelineCount, 2);

    // 4. Fetch pipeline workspace & export DSL
    const pipeData = await (
      await fetch(`${srv.url}/api/projects/e2e-video/pipelines/${encodeURIComponent(addedPipe.pipeline.id)}`)
    ).json();
    assert.equal(pipeData.validation.valid, true);
    assert.ok(pipeData.graph.nodes.some((n) => n.type === 'control.iterator'));

    const dslRes = await (
      await fetch(
        `${srv.url}/api/projects/e2e-video/pipelines/${encodeURIComponent(addedPipe.pipeline.id)}/export-dsl`,
      )
    ).json();
    assert.equal(dslRes.dsl.schemaVersion, 'coodance-pipeline/v2');

    // 5. Seed official 10-scene demo on v2 multi-pipeline structure
    const demoRes = await fetch(`${srv.url}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ demo: true, slug: 'demo-v2' }),
    });
    assert.equal(demoRes.status, 201);
    const demoJson = await demoRes.json();
    assert.equal(demoJson.project.sceneCount, 10);
    assert.equal(demoJson.project.hasVoiceover, true);

    // 6. Streamable HTTP MCP /mcp initialize & tools/list (verify 8 unified pipeline tools)
    const mcpInit = await fetch(`${srv.url}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'e2e-test', version: '1.0.0' },
        },
      }),
    });
    assert.equal(mcpInit.status, 200);
    const sessionId = mcpInit.headers.get('mcp-session-id');
    assert.ok(sessionId, 'Expected Mcp-Session-Id header');

    const mcpToolsRes = await fetch(`${srv.url}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'Mcp-Session-Id': sessionId,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
        params: {},
      }),
    });
    assert.equal(mcpToolsRes.status, 200);
    const mcpToolsBody = await mcpToolsRes.json();
    const toolNames = (mcpToolsBody.result?.tools || []).map((t) => t.name).sort();
    assert.deepEqual(toolNames, [
      'coodance_edit_pipeline_artifact',
      'coodance_get_run_status',
      'coodance_manage_assets',
      'coodance_manage_pipeline',
      'coodance_manage_project',
      'coodance_manage_snapshot',
      'coodance_manage_templates',
      'coodance_run_pipeline',
    ]);

    // 7. Validation & error guards (no unhandled promise rejections / no phantom pipelines / Range 416)
    const badPut = await fetch(`${srv.url}/api/projects/e2e-video/pipelines/default`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(badPut.status, 400);

    const badTargetRun = await fetch(`${srv.url}/api/projects/e2e-video/pipelines/default/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'single-node', targetNodeId: 'does_not_exist' }),
    });
    assert.equal(badTargetRun.status, 400, 'Invalid targetNodeId should return 400 synchronously instead of crashing');

    const phantomWrite = await fetch(
      `${srv.url}/api/projects/e2e-video/pipelines/nonexistent-pipe/workspace/script`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ script: 'hello' }),
      },
    );
    assert.equal(phantomWrite.status, 400, 'Writing workspace of unknown pipeline must fail');
    assert.equal(
      fs.existsSync(path.join(wsDir, 'e2e-video', 'pipelines', 'nonexistent-pipe')),
      false,
      'Must not create phantom pipeline directory',
    );

    const rangeBad = await fetch(
      `${srv.url}/api/projects/e2e-video/files/pipelines/default/workspace/script.txt`,
      { headers: { Range: 'bytes=9999999-99999999' } },
    );
    assert.equal(rangeBad.status, 416);

    // 8. MCP coodance_manage_pipeline update with omitted id must still detect self-cycle
    const selfCycleRes = await fetch(`${srv.url}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'Mcp-Session-Id': sessionId,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'coodance_manage_pipeline',
          arguments: {
            action: 'update',
            projectSlug: 'e2e-video',
            pipelineId: 'default',
            graphJson: JSON.stringify({
              name: 'Self Cycle',
              version: '2.0.0',
              nodes: [
                {
                  id: 'start',
                  type: 'control.start',
                  label: 'Start',
                  position: { x: 0, y: 0 },
                  config: {
                    variables: [{ key: 'x', label: 'X', type: 'string', pipelineRef: '{{pipeline.default.script}}' }],
                  },
                },
              ],
              edges: [],
            }),
          },
        },
      }),
    });
    const selfCycleBody = await selfCycleRes.json();
    assert.equal(selfCycleBody.result?.isError, true);
    assert.ok(selfCycleBody.result?.content?.[0]?.text?.includes('CROSS_PIPELINE_CYCLE'));

    // 9. MCP-triggered run must broadcast each pipeline-event EXACTLY ONCE over WebSocket (no duplicates!)
    const wsUrl = srv.url.replace(/^http/, 'ws') + '/ws';
    const receivedEvents = [];
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'pipeline-event') receivedEvents.push(msg.payload);
      } catch {
        // ignore
      }
    });

    const mcpRunRes = await fetch(`${srv.url}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'Mcp-Session-Id': sessionId,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'coodance_run_pipeline',
          arguments: {
            action: 'run',
            projectSlug: 'e2e-video',
            pipelineId: 'default',
            mode: 'single-node',
            targetNodeId: 'start',
          },
        },
      }),
    });
    const mcpRunBody = await mcpRunRes.json();
    assert.notEqual(mcpRunBody.result?.isError, true);
    const mcpRunParsed = JSON.parse(mcpRunBody.result.content[0].text);
    const runId = mcpRunParsed.runId;

    // Wait up to 3s for run-completed event
    const deadline = Date.now() + 3000;
    while (
      Date.now() < deadline &&
      !receivedEvents.some((ev) => ev.runId === runId && ev.type === 'run-completed')
    ) {
      await new Promise((r) => setTimeout(r, 40));
    }
    ws.close();

    const startedForRun = receivedEvents.filter((ev) => ev.runId === runId && ev.type === 'run-started');
    const completedForRun = receivedEvents.filter((ev) => ev.runId === runId && ev.type === 'run-completed');
    assert.equal(startedForRun.length, 1, `Expected exactly 1 run-started WS event, got ${startedForRun.length}`);
    assert.equal(completedForRun.length, 1, `Expected exactly 1 run-completed WS event, got ${completedForRun.length}`);

    // 10. CLI scripts smoke test: validate-edit-plan.mjs (no --pipeline flag), run-pipeline.mjs (slug="default"),
    // init-project.mjs (slug === title) & inspect-assets.mjs (slug="6")
    const cliEnv = { ...process.env, COODANCE_WORKSPACE: wsDir };
    const valOut = execFileSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts/validate-edit-plan.mjs'), 'e2e-video'],
      { env: cliEnv, encoding: 'utf8' },
    );
    assert.equal(JSON.parse(valOut).valid, true);

    execFileSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts/init-project.mjs'), 'default', '--title', 'Default Slug Project'],
      { env: cliEnv, encoding: 'utf8' },
    );
    const runCliOut = execFileSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts/run-pipeline.mjs'), 'default', '--mode', 'single-node', '--node', 'start'],
      { env: cliEnv, encoding: 'utf8' },
    );
    assert.ok(runCliOut.includes('Final status: succeeded'));

    execFileSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts/init-project.mjs'), 'same-slug', '--title', 'same-slug'],
      { env: cliEnv, encoding: 'utf8' },
    );
    assert.equal(fs.existsSync(path.join(wsDir, 'same-slug', 'project.json')), true);

    execFileSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts/init-project.mjs'), '6', '--title', 'Numeric Slug'],
      { env: cliEnv, encoding: 'utf8' },
    );
    const inspectSixOut = execFileSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts/inspect-assets.mjs'), '6'],
      { env: cliEnv, encoding: 'utf8' },
    );
    assert.ok(inspectSixOut.includes('Manifest written'));

    // 11. Phantom project rejection across pipeline, assets, and snapshot routes (must NOT create directory on disk)
    const ghostPipeRes = await fetch(`${srv.url}/api/projects/phantom-ghost/pipelines/default`);
    assert.equal(ghostPipeRes.status, 404);
    const ghostInspectRes = await fetch(`${srv.url}/api/projects/phantom-ghost/assets/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(ghostInspectRes.status, 404);
    const ghostSnapsRes = await fetch(`${srv.url}/api/projects/phantom-ghost/snapshots`);
    assert.equal(ghostSnapsRes.status, 404);
    assert.equal(
      fs.existsSync(path.join(wsDir, 'phantom-ghost')),
      false,
      'Non-existent project requests must never create phantom project directories',
    );

    // 12. Malformed HTTP Range headers must return 416; valid suffix Range must return 206
    const badRangeRes = await fetch(`${srv.url}/api/projects/e2e-video/files/project.json`, {
      headers: { Range: 'bytes=invalid' },
    });
    assert.equal(badRangeRes.status, 416);
    const emptyRangeRes = await fetch(`${srv.url}/api/projects/e2e-video/files/project.json`, {
      headers: { Range: 'bytes=-' },
    });
    assert.equal(emptyRangeRes.status, 416);
    const suffixRangeRes = await fetch(`${srv.url}/api/projects/e2e-video/files/project.json`, {
      headers: { Range: 'bytes=-5' },
    });
    assert.equal(suffixRangeRes.status, 206);
    assert.equal((await suffixRangeRes.text()).length, 5);

    // 13. Concurrent double-resume HTTP race: exactly one 202 and one 400
    const pausePipeRes = await fetch(`${srv.url}/api/projects/e2e-video/pipelines`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'race-pipe', name: 'Race Pipe', blank: true }),
    });
    assert.equal(pausePipeRes.status, 201);
    const raceGraph = {
      id: 'race-pipe',
      name: 'Race Pipe',
      version: '2.0.0',
      nodes: [
        { id: 'start', type: 'control.start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
        {
          id: 'script',
          type: 'script.editor',
          label: 'Script',
          position: { x: 200, y: 0 },
          config: { inlineText: 'Line 1.\nLine 2.' },
          reviewBreakpoint: { pauseBefore: true, pauseAfter: false },
        },
      ],
      edges: [{ id: 'e1', source: 'start', target: 'script' }],
    };
    const putRaceRes = await fetch(`${srv.url}/api/projects/e2e-video/pipelines/race-pipe`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(raceGraph),
    });
    assert.equal(putRaceRes.status, 200);
    const startRaceRes = await fetch(`${srv.url}/api/projects/e2e-video/pipelines/race-pipe/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'full' }),
    });
    assert.equal(startRaceRes.status, 202);
    const { runId: raceRunId } = await startRaceRes.json();

    // Poll until waiting_review
    const pauseDeadline = Date.now() + 4000;
    let pausedOk = false;
    while (Date.now() < pauseDeadline) {
      const st = await (
        await fetch(`${srv.url}/api/projects/e2e-video/pipelines/race-pipe/runs/${raceRunId}`)
      ).json();
      if (st.run?.status === 'waiting_review') {
        pausedOk = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.equal(pausedOk, true, 'Expected race-pipe run to reach waiting_review');

    const [resA, resB] = await Promise.all([
      fetch(`${srv.url}/api/projects/e2e-video/pipelines/race-pipe/runs/${raceRunId}/resume`, { method: 'POST' }),
      fetch(`${srv.url}/api/projects/e2e-video/pipelines/race-pipe/runs/${raceRunId}/resume`, { method: 'POST' }),
    ]);
    const raceStatuses = [resA.status, resB.status].sort((a, b) => a - b);
    assert.deepEqual(raceStatuses, [202, 400], `Expected [202, 400] for double-resume race, got ${JSON.stringify(raceStatuses)}`);

    // Wait briefly for resumed race-pipe run to finish cleanly before subsequent checks
    const raceDoneDeadline = Date.now() + 4000;
    while (Date.now() < raceDoneDeadline) {
      const st = await (
        await fetch(`${srv.url}/api/projects/e2e-video/pipelines/race-pipe/runs/${raceRunId}`)
      ).json();
      if (st.run?.status && st.run.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 30));
    }

    // 14. Case-variant cross-pipeline self-reference detection via REST validate & MCP update
    const caseValidateRes = await fetch(`${srv.url}/api/projects/e2e-video/pipelines/Default/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        graph: {
          name: 'Case Self Ref',
          version: '2.0.0',
          nodes: [
            {
              id: 'start',
              type: 'control.start',
              label: 'Start',
              position: { x: 0, y: 0 },
              config: {
                variables: [{ key: 'x', label: 'X', type: 'string', pipelineRef: '{{pipeline.default.script}}' }],
              },
            },
          ],
          edges: [],
        },
      }),
    });
    assert.equal(caseValidateRes.status, 200);
    const caseValidateBody = await caseValidateRes.json();
    assert.equal(caseValidateBody.validation.valid, false);
    assert.ok(caseValidateBody.validation.errors.some((e) => e.code === 'CROSS_PIPELINE_CYCLE'));

    const mcpCaseSelfRes = await fetch(`${srv.url}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'Mcp-Session-Id': sessionId,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'coodance_manage_pipeline',
          arguments: {
            action: 'update',
            projectSlug: 'e2e-video',
            pipelineId: 'Default',
            graphJson: JSON.stringify({
              name: 'Case Self Ref MCP',
              version: '2.0.0',
              nodes: [
                {
                  id: 'start',
                  type: 'control.start',
                  label: 'Start',
                  position: { x: 0, y: 0 },
                  config: {
                    variables: [{ key: 'x', label: 'X', type: 'string', pipelineRef: '{{pipeline.DEFAULT.script}}' }],
                  },
                },
              ],
              edges: [],
            }),
          },
        },
      }),
    });
    const mcpCaseSelfBody = await mcpCaseSelfRes.json();
    assert.equal(mcpCaseSelfBody.result?.isError, true);
    assert.ok(mcpCaseSelfBody.result?.content?.[0]?.text?.includes('CROSS_PIPELINE_CYCLE'));

    // 15. PUT /pipelines/:pipelineId & MCP update MUST reject non-existent pipelines with 404 / error (no silent creation)
    const ghostPutRes = await fetch(`${srv.url}/api/projects/e2e-video/pipelines/nonexistent-put-pipe`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Should Not Exist',
        version: '2.0.0',
        nodes: [{ id: 'start', type: 'control.start', label: 'Start', position: { x: 0, y: 0 }, config: {} }],
        edges: [],
      }),
    });
    assert.equal(ghostPutRes.status, 404, 'PUT on non-existent pipeline must return 404');
    assert.equal(
      fs.existsSync(path.join(wsDir, 'e2e-video', 'pipelines', 'nonexistent-put-pipe')),
      false,
      'PUT must NOT silently create non-existent pipeline directory',
    );

    const ghostMcpUpdateRes = await fetch(`${srv.url}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'Mcp-Session-Id': sessionId,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: {
          name: 'coodance_manage_pipeline',
          arguments: {
            action: 'update',
            projectSlug: 'e2e-video',
            pipelineId: 'nonexistent-mcp-pipe',
            graphJson: JSON.stringify({
              name: 'Should Not Exist',
              version: '2.0.0',
              nodes: [{ id: 'start', type: 'control.start', label: 'Start', position: { x: 0, y: 0 }, config: {} }],
              edges: [],
            }),
          },
        },
      }),
    });
    const ghostMcpUpdateBody = await ghostMcpUpdateRes.json();
    assert.equal(ghostMcpUpdateBody.result?.isError, true, 'MCP update on non-existent pipeline must fail');
    assert.equal(
      fs.existsSync(path.join(wsDir, 'e2e-video', 'pipelines', 'nonexistent-mcp-pipe')),
      false,
    );

    // 16. POST /api/templates rejects invalid cyclic graph
    const badTplRes = await fetch(`${srv.url}/api/templates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Bad Cyclic Template',
        graph: {
          name: 'Bad Cyclic Template',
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
    });
    assert.equal(badTplRes.status, 400, 'Saving invalid cyclic template must return 400');

    // 17. Snapshot restore (REST & MCP) cancels active runs cleanly before restoring
    const snapRes = await fetch(`${srv.url}/api/projects/e2e-video/snapshots`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: 'Before restore-cancel test' }),
    });
    assert.equal(snapRes.status, 201);
    const { snapshot: savedSnap } = await snapRes.json();

    // Start a multi-item Iterator AI Video fallback run so it stays active long enough to be cancelled by restore
    const slowPipeRes = await fetch(`${srv.url}/api/projects/e2e-video/pipelines`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'slow-restore-pipe', name: 'Slow Restore Pipe', blank: true }),
    });
    assert.equal(slowPipeRes.status, 201);
    await fetch(`${srv.url}/api/projects/e2e-video/pipelines/slow-restore-pipe`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'slow-restore-pipe',
        name: 'Slow Restore Pipe',
        version: '2.0.0',
        nodes: [
          { id: 'start', type: 'control.start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
          {
            id: 'iter',
            type: 'control.iterator',
            label: 'Iter',
            position: { x: 200, y: 0 },
            config: { itemsExpr: '["a","b","c","d"]', concurrency: 1, errorStrategy: 'skip-failed' },
          },
          {
            id: 'vid',
            type: 'media.ai-video',
            label: 'Vid',
            parentId: 'iter',
            position: { x: 20, y: 60 },
            config: { promptTemplate: '{{item}} {{index}} restore-test', adapter: 'local-fallback', durationSec: 4, reuseCached: false },
          },
        ],
        edges: [{ id: 'e1', source: 'start', target: 'iter' }],
      }),
    });

    const slowRunStart = await fetch(`${srv.url}/api/projects/e2e-video/pipelines/slow-restore-pipe/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'full' }),
    });
    assert.equal(slowRunStart.status, 202);
    const { runId: slowRunId } = await slowRunStart.json();

    // Immediately trigger REST snapshot restore while slow run is active
    const restoreRes = await fetch(
      `${srv.url}/api/projects/e2e-video/snapshots/${encodeURIComponent(savedSnap.tag)}/restore`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      },
    );
    assert.equal(restoreRes.status, 200);
    // After restore returns, activePipelineRuns for that project must be 0 AND the active run must have been cancelled!
    const healthAfterRestore = await (await fetch(`${srv.url}/api/health`)).json();
    assert.equal(healthAfterRestore.activePipelineRuns, 0, 'Snapshot restore must cancel and await active runs');
    const cancelledRunInfo = await (
      await fetch(`${srv.url}/api/projects/e2e-video/pipelines/slow-restore-pipe/runs/${slowRunId}`)
    ).json();
    assert.equal(cancelledRunInfo.run?.status, 'cancelled', 'REST snapshot restore must cancel active pipeline run');

    // Also verify MCP coodance_manage_snapshot restore cancels an active run before restoring
    const slowRunStart2 = await fetch(`${srv.url}/api/projects/e2e-video/pipelines/slow-restore-pipe/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'full' }),
    });
    assert.equal(slowRunStart2.status, 202);
    const { runId: slowRunId2 } = await slowRunStart2.json();
    const mcpRestoreRes = await fetch(`${srv.url}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'Mcp-Session-Id': sessionId,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: {
          name: 'coodance_manage_snapshot',
          arguments: {
            action: 'restore',
            projectSlug: 'e2e-video',
            tag: savedSnap.tag,
          },
        },
      }),
    });
    const mcpRestoreBody = await mcpRestoreRes.json();
    assert.notEqual(mcpRestoreBody.result?.isError, true, `MCP snapshot restore failed: ${JSON.stringify(mcpRestoreBody)}`);
    const healthAfterMcpRestore = await (await fetch(`${srv.url}/api/health`)).json();
    assert.equal(healthAfterMcpRestore.activePipelineRuns, 0, 'MCP snapshot restore must cancel active runs');
    const cancelledRunInfo2 = await (
      await fetch(`${srv.url}/api/projects/e2e-video/pipelines/slow-restore-pipe/runs/${slowRunId2}`)
    ).json();
    assert.equal(cancelledRunInfo2.run?.status, 'cancelled', 'MCP snapshot restore must cancel active pipeline run');

    // 18. Snapshot restore with non-existent tag must NOT cancel active runs (404 REST / isError MCP) & rejects path-traversal filePath
    const slowRunStart3 = await fetch(`${srv.url}/api/projects/e2e-video/pipelines/slow-restore-pipe/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'full' }),
    });
    assert.equal(slowRunStart3.status, 202);
    const { runId: slowRunId3 } = await slowRunStart3.json();

    const missingTagRes = await fetch(
      `${srv.url}/api/projects/e2e-video/snapshots/snap-does-not-exist/restore`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) },
    );
    assert.equal(missingTagRes.status, 404, 'Non-existent snapshot tag restore must return 404');

    const traversalRestoreRes = await fetch(
      `${srv.url}/api/projects/e2e-video/snapshots/${encodeURIComponent(savedSnap.tag)}/restore`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filePath: '../escape.txt' }),
      },
    );
    assert.equal(traversalRestoreRes.status, 400, 'Path-traversal snapshot restore filePath must return 400');

    // Invalid restore requests must NOT have cancelled slowRunId3
    const stillRunningInfo = await (
      await fetch(`${srv.url}/api/projects/e2e-video/pipelines/slow-restore-pipe/runs/${slowRunId3}`)
    ).json();
    assert.notEqual(
      stillRunningInfo.run?.status,
      'cancelled',
      'Invalid/missing snapshot restore must NOT cancel active runs',
    );

    // Clean up slowRunId3 cleanly
    await fetch(`${srv.url}/api/projects/e2e-video/pipelines/slow-restore-pipe/runs/${slowRunId3}/cancel`, {
      method: 'POST',
    });
  } finally {
    await srv.close();
    if (prevTpl === undefined) delete process.env.COODANCE_TEMPLATES_DIR;
    else process.env.COODANCE_TEMPLATES_DIR = prevTpl;
    fs.rmSync(wsDir, { recursive: true, force: true });
    fs.rmSync(tplDir, { recursive: true, force: true });
  }
});
