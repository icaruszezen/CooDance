import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn, ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import multer from 'multer';
import {
  AgentClientId,
  AppSettings,
  AssetsManifest,
  BUILTIN_UPDATE_MIRRORS,
  EditPlan,
  ImportAssetOptions,
  InstallAgentOptions,
  LOTTIE_PRESETS,
  MODULE_CATEGORIES,
  PipelineGraph,
  PipelineRunner,
  SFX_PRESETS,
  SfxPresetId,
  UpdateCheckResult,
  UpdateMirrorMode,
  buildAgentContextPrompt,
  buildSkillZipBuffer,
  checkFfmpegHealth,
  checkForUpdates,
  createProjectPipeline,
  createProjectSnapshot,
  defaultModuleRegistry,
  deleteCustomTemplate,
  deleteProjectPipeline,
  duplicateProjectPipeline,
  ensureProjectMigrated,
  exportPipelineToDsl,
  fetchAndSaveLogo,
  fetchAndSaveLottie,
  generateAiEditPlan,
  generateProjectSfx,
  getAgentIntegrationInfo,
  getAppVersion,
  getPipelineGraph,
  getPipelineWorkspaceData,
  getProjectAllPipelineGraphs,
  getProjectSummary,
  getSnapshotDiff,
  getTemplateById,
  importProjectAsset,
  importTemplateFromDsl,
  initProject,
  inspectProjectAssets,
  installAgentIntegration,
  listAllTemplates,
  listProjectSnapshots,
  listProjects,
  loadProjectManifest,
  loadSettings,
  maskSettingsForClient,
  probeUpdateMirrors,
  readSkillBundleFiles,
  renderProjectVideo,
  resolveLlmProfile,
  resolveProjectPaths,
  resolveRemotionPackageDir,
  resolveSafeProjectFile,
  restoreProjectSnapshot,
  runTtsPipeline,
  sanitizePipelineId,
  saveCustomTemplate,
  savePipelineGraph,
  saveSettings,
  scopePathsToPipeline,
  searchLocalLogos,
  seedDemoProject,
  snapshotTagExists,
  syncProjectForRemotionStudio,
  uninstallAgentIntegration,
  validateEditPlan,
  validatePipelineGraph,
} from '@coodance/core';
import {
  COODANCE_MCP_RESOURCES_CATALOG,
  COODANCE_MCP_TOOLS_CATALOG,
  mountCoodanceMcpHttp,
} from '@coodance/mcp';
import { StudioEventHub } from './ws.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface StartServerOptions {
  port?: number;
  host?: string;
  staticWebDir?: string;
  workspaceDirOverride?: string;
  isDesktop?: boolean;
  fixedPortRequested?: number | null;
  portFallbackReason?: string;
  electronExecutablePath?: string;
  mcpStdioScriptPath?: string;
  skillSourceDir?: string;
}

export interface RunningStudioServer {
  port: number;
  host: string;
  url: string;
  close: () => Promise<void>;
}

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const map: Record<string, string> = {
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
    '.mkv': 'video/x-matroska',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.m4a': 'audio/mp4',
    '.ogg': 'audio/ogg',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.json': 'application/json; charset=utf-8',
    '.srt': 'text/plain; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
    '.md': 'text/markdown; charset=utf-8',
  };
  return map[ext] || 'application/octet-stream';
}

function resolveDefaultWebDist(): string | null {
  const candidates = [
    path.resolve(__dirname, '../../web/dist'),
    path.resolve(process.cwd(), 'apps/web/dist'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'index.html'))) return c;
  }
  return null;
}

function readAssetsManifestSafe(filePath: string): AssetsManifest | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as AssetsManifest;
  } catch {
    return null;
  }
}

export async function startStudioServer(
  options: StartServerOptions = {},
): Promise<RunningStudioServer> {
  if (options.workspaceDirOverride) {
    process.env.COODANCE_WORKSPACE = options.workspaceDirOverride;
  }

  let settings: AppSettings = loadSettings();
  fs.mkdirSync(settings.workspaceDir, { recursive: true });

  const app = express();
  const httpServer = http.createServer(app);
  const hub = new StudioEventHub(httpServer, () => settings.security.webAccessToken || '');
  hub.watchWorkspace(settings.workspaceDir);

  const pipelineRunner = new PipelineRunner(defaultModuleRegistry);
  const unsubscribeRunner = pipelineRunner.subscribe((ev) => {
    hub.emitPipelineEvent(ev);
    hub.emitProgress({
      jobId: ev.runId,
      projectSlug: ev.projectSlug,
      pipelineId: ev.pipelineId,
      runId: ev.runId,
      nodeId: ev.nodeId,
      kind: 'pipeline',
      stage: ev.stage || ev.type,
      progress:
        typeof ev.progress === 'number'
          ? ev.progress
          : ev.type === 'run-completed' || ev.type === 'run-failed' || ev.type === 'run-cancelled'
            ? 1
            : 0.4,
      message: ev.message,
      level: ev.level || (ev.type.includes('failed') ? 'error' : ev.type.includes('completed') ? 'success' : 'info'),
    });
  });

  let studioProc: ChildProcess | null = null;
  let actualPortRef = 0;
  let defaultServerUrlRef = '';

  app.use(
    cors({
      exposedHeaders: ['Mcp-Session-Id'],
      allowedHeaders: [
        'Content-Type',
        'Authorization',
        'x-coodance-token',
        'Mcp-Session-Id',
        'MCP-Protocol-Version',
        'Last-Event-ID',
      ],
    }),
  );
  app.use(express.json({ limit: '50mb' }));

  const isAuthorizedRequest = (req: Request): boolean => {
    const required = settings.security.webAccessToken;
    if (!required) return true;
    const authHeader = req.headers.authorization || '';
    const headerToken = authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : String(req.headers['x-coodance-token'] || '');
    const queryToken = typeof req.query.token === 'string' ? req.query.token : '';
    return headerToken === required || queryToken === required;
  };

  // Mount Streamable HTTP MCP endpoint (/mcp) sharing settings, auth, and live pipelineRunner.
  // Note: pipelineRunner.subscribe() above already broadcasts all pipeline/progress events to hub,
  // so we intentionally omit duplicate onPipelineEvent/onProgress callbacks here.
  const mcpHttp = mountCoodanceMcpHttp(app, {
    path: '/mcp',
    getSettings: () => settings,
    pipelineRunner,
    isEnabled: () => settings.mcp.enabled,
    authorize: isAuthorizedRequest,
  });

  // Optional access token middleware for self-hosted Web mode
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    if (req.path === '/health' || isAuthorizedRequest(req)) {
      next();
      return;
    }
    res.status(401).json({ error: 'Unauthorized: invalid or missing access token' });
  });

  let lastUpdateCheck: UpdateCheckResult | null = null;
  const appVersion = getAppVersion();

  // 1. Health & Diagnostics
  app.get('/api/health', async (_req, res) => {
    const ffmpeg = await checkFfmpegHealth(settings.ffmpeg);
    res.json({
      ok: true,
      version: appVersion,
      architecture: 'v2-modular-pipeline',
      platform: process.platform,
      arch: process.arch,
      nodeVersion: process.version,
      workspaceDir: settings.workspaceDir,
      authRequired: Boolean(settings.security.webAccessToken),
      activePipelineRuns: pipelineRunner.getActiveRunCount(),
      mcp: {
        enabled: settings.mcp.enabled,
        endpoint: '/mcp',
        activeSessions: mcpHttp.getActiveSessionCount(),
      },
      ffmpeg,
    });
  });

  // 2. Settings
  app.get('/api/settings', async (_req, res) => {
    const ffmpeg = await checkFfmpegHealth(settings.ffmpeg);
    res.json({
      settings: maskSettingsForClient(settings),
      ffmpeg,
    });
  });

  app.put('/api/settings', async (req, res) => {
    try {
      const incoming = req.body as Partial<AppSettings>;
      settings = saveSettings(incoming);
      fs.mkdirSync(settings.workspaceDir, { recursive: true });
      hub.watchWorkspace(settings.workspaceDir);
      const ffmpeg = await checkFfmpegHealth(settings.ffmpeg);
      res.json({ settings: maskSettingsForClient(settings), ffmpeg });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // 2.5 Auto-Update Status, Version Check & Mirror Probe
  app.get('/api/update/status', (_req, res) => {
    res.json({
      currentVersion: appVersion,
      isDesktop: Boolean(options.isDesktop),
      platform: process.platform,
      arch: process.arch,
      updateSettings: settings.update,
      mirrors: BUILTIN_UPDATE_MIRRORS,
      lastCheck: lastUpdateCheck,
    });
  });

  app.post('/api/update/check', async (req, res) => {
    try {
      const body = (req.body || {}) as {
        mirrorMode?: UpdateMirrorMode;
        customMirrorPrefix?: string;
        includePrerelease?: boolean;
      };
      const effectiveUpdateSettings = {
        ...settings.update,
        ...(body.mirrorMode ? { mirrorMode: body.mirrorMode } : {}),
        ...(typeof body.customMirrorPrefix === 'string'
          ? { customMirrorPrefix: body.customMirrorPrefix.trim() }
          : {}),
        ...(typeof body.includePrerelease === 'boolean'
          ? { includePrerelease: body.includePrerelease }
          : {}),
      };
      const result = await checkForUpdates({
        settings: effectiveUpdateSettings,
        target: {
          isDesktop: Boolean(options.isDesktop),
          platform: process.platform,
          arch: process.arch,
          installKind: options.isDesktop ? 'nsis' : 'web',
          currentVersion: appVersion,
        },
      });
      lastUpdateCheck = result;
      settings = saveSettings({
        update: {
          ...settings.update,
          lastCheckedAt: result.checkedAt,
        },
      });
      res.json({ result, updateSettings: settings.update });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/update/test-mirrors', async (req, res) => {
    try {
      const body = (req.body || {}) as {
        mirrorMode?: UpdateMirrorMode;
        customMirrorPrefix?: string;
      };
      const results = await probeUpdateMirrors({
        mirrorMode: body.mirrorMode || settings.update.mirrorMode,
        customMirrorPrefix:
          typeof body.customMirrorPrefix === 'string'
            ? body.customMirrorPrefix
            : settings.update.customMirrorPrefix,
      });
      res.json({ results });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/update/skip', (req, res) => {
    try {
      const body = (req.body || {}) as { version?: string };
      const version = typeof body.version === 'string' ? body.version.trim() : '';
      settings = saveSettings({
        update: {
          ...settings.update,
          skippedVersion: version,
        },
      });
      if (lastUpdateCheck) {
        lastUpdateCheck = {
          ...lastUpdateCheck,
          isSkipped: Boolean(version && version.replace(/^v/i, '') === lastUpdateCheck.latestVersion),
        };
      }
      res.json({ updateSettings: settings.update, lastCheck: lastUpdateCheck });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // 3. Module Catalog & Pipeline Templates
  app.get('/api/modules/catalog', (_req, res) => {
    res.json({
      categories: MODULE_CATEGORIES,
      modules: defaultModuleRegistry.listCatalog(),
    });
  });

  app.get('/api/templates', (_req, res) => {
    try {
      res.json({ templates: listAllTemplates() });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/templates/:templateId', (req, res) => {
    const tpl = getTemplateById(req.params.templateId);
    if (!tpl) {
      res.status(404).json({ error: 'Template not found' });
      return;
    }
    res.json({ template: tpl });
  });

  app.post('/api/templates', async (req, res) => {
    try {
      const body = req.body as {
        name: string;
        nameEn?: string;
        description?: string;
        tags?: string[];
        icon?: string;
        projectSlug?: string;
        pipelineId?: string;
        graph?: PipelineGraph;
      };

      let graph = body.graph;
      if (!graph && body.projectSlug && body.pipelineId) {
        const paths = resolveProjectPaths(settings.workspaceDir, body.projectSlug);
        await ensureProjectMigrated(paths);
        graph = getPipelineGraph(paths, body.pipelineId);
      }

      if (!graph) {
        res.status(400).json({ error: 'Provide either `graph` or (`projectSlug` + `pipelineId`).' });
        return;
      }

      const template = saveCustomTemplate({
        name: body.name || graph.name,
        nameEn: body.nameEn,
        description: body.description,
        tags: body.tags,
        icon: body.icon,
        graph,
      });
      res.status(201).json({ template, templates: listAllTemplates() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/templates/import-dsl', (req, res) => {
    try {
      const { dsl, name } = req.body as { dsl: string | unknown; name?: string };
      const template = importTemplateFromDsl(dsl, name);
      res.status(201).json({ template, templates: listAllTemplates() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete('/api/templates/:templateId', (req, res) => {
    try {
      const ok = deleteCustomTemplate(req.params.templateId);
      res.json({ ok, templates: listAllTemplates() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // 4. Multi-Pipeline Projects CRUD
  app.get('/api/projects', async (_req, res) => {
    try {
      const projects = await listProjects(settings.workspaceDir);
      res.json({ workspaceDir: settings.workspaceDir, projects });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects', async (req, res) => {
    try {
      const { slug, title, description, theme, templateId, pipelineName, demo } = req.body as {
        slug?: string;
        title?: string;
        description?: string;
        theme?: EditPlan['theme'];
        templateId?: string;
        pipelineName?: string;
        demo?: boolean;
      };
      const targetSlug = slug?.trim() || (demo ? 'demo-coodance-launch' : `video-${Date.now()}`);
      const hasDoubaoCreds = Boolean(settings.tts.doubao.appId && settings.tts.doubao.accessToken);
      const demoTts =
        demo && settings.tts.defaultProvider === 'doubao' && hasDoubaoCreds
          ? {
              provider: 'doubao' as const,
              voice: settings.tts.doubao.voiceType || 'zh_male_m191_uranus_bigtts',
              speed: settings.tts.defaultSpeed || 1.08,
              silenceThresholdDb: settings.tts.silenceThresholdDb,
              maxInternalPauseMs: settings.tts.maxInternalPauseMs,
              paragraphPauseMs: settings.tts.paragraphPauseMs,
              sentencePauseMs: settings.tts.sentencePauseMs,
              doubaoAppId: settings.tts.doubao.appId,
              doubaoAccessToken: settings.tts.doubao.accessToken,
              doubaoResourceId: settings.tts.doubao.resourceId,
              doubaoEndpoint: settings.tts.doubao.endpoint,
            }
          : undefined;

      const paths = demo
        ? await seedDemoProject(settings.workspaceDir, targetSlug, settings.ffmpeg, { tts: demoTts })
        : await initProject(settings.workspaceDir, targetSlug, {
            title,
            description,
            theme,
            templateId,
            pipelineName,
          });
      const summary = await getProjectSummary(settings.workspaceDir, paths.slug);
      res.status(201).json({ project: summary });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/projects/:slug', async (req, res) => {
    try {
      const paths = resolveProjectPaths(settings.workspaceDir, req.params.slug);
      if (!fs.existsSync(paths.root)) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const projectManifest = await ensureProjectMigrated(paths);
      const summary = await getProjectSummary(settings.workspaceDir, paths.slug);
      const assetsManifest = readAssetsManifestSafe(paths.assetsManifestFile);
      const snapshots = await listProjectSnapshots(paths);
      const activeRuns = pipelineRunner.listActiveRuns(paths.slug);

      res.json({
        summary,
        projectManifest,
        manifest: assetsManifest,
        snapshots,
        activeRuns,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete('/api/projects/:slug', async (req, res) => {
    try {
      const paths = resolveProjectPaths(settings.workspaceDir, req.params.slug);
      await pipelineRunner.cancelActiveRunsForScopeAndWait(paths.slug);
      if (fs.existsSync(paths.root)) {
        fs.rmSync(paths.root, { recursive: true, force: true });
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // 5. Multi-Pipeline CRUD, Validation, DSL & Execution
  app.get('/api/projects/:slug/pipelines', async (req, res) => {
    try {
      const summary = await getProjectSummary(settings.workspaceDir, req.params.slug);
      res.json({ pipelines: summary.pipelines, defaultPipelineId: summary.defaultPipelineId });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:slug/pipelines', async (req, res) => {
    try {
      const paths = resolveProjectPaths(settings.workspaceDir, req.params.slug);
      await ensureProjectMigrated(paths);
      const { id, name, description, templateId, dsl, blank, theme, topic } = req.body as {
        id?: string;
        name?: string;
        description?: string;
        templateId?: string;
        dsl?: string | unknown;
        blank?: boolean;
        theme?: EditPlan['theme'];
        topic?: string;
      };
      const pipeline = createProjectPipeline(paths, {
        id,
        name: name?.trim() || '新建流水线',
        description,
        templateId,
        dsl,
        blank,
        theme,
        topic,
      });
      const summary = await getProjectSummary(settings.workspaceDir, paths.slug);
      res.status(201).json({ pipeline, project: summary });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/projects/:slug/pipelines/:pipelineId', async (req, res) => {
    try {
      const paths = resolveProjectPaths(settings.workspaceDir, req.params.slug);
      await ensureProjectMigrated(paths);
      const projectSummary = await getProjectSummary(settings.workspaceDir, paths.slug);
      const data = getPipelineWorkspaceData(paths, req.params.pipelineId);
      const liveRuns = pipelineRunner.listRuns(paths, req.params.pipelineId, 20);
      const assetsManifest = readAssetsManifestSafe(paths.assetsManifestFile);
      const snapshots = await listProjectSnapshots(paths);
      const siblings = getProjectAllPipelineGraphs(paths);
      const validation = validatePipelineGraph(data.graph, defaultModuleRegistry, {
        siblingPipelines: siblings,
      });

      res.json({
        projectSummary,
        ...data,
        runs: liveRuns,
        manifest: assetsManifest,
        snapshots,
        validation,
      });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.put('/api/projects/:slug/pipelines/:pipelineId', async (req, res) => {
    try {
      const paths = resolveProjectPaths(settings.workspaceDir, req.params.slug);
      await ensureProjectMigrated(paths);
      const safePipelineId = sanitizePipelineId(req.params.pipelineId);
      const existing = getPipelineGraph(paths, safePipelineId);
      const incoming = req.body as Partial<PipelineGraph> | null;
      if (
        !incoming ||
        typeof incoming !== 'object' ||
        !Array.isArray(incoming.nodes) ||
        !Array.isArray(incoming.edges)
      ) {
        res.status(400).json({ error: 'Invalid pipeline graph payload: `nodes` and `edges` arrays are required.' });
        return;
      }
      const normalized: PipelineGraph = {
        ...(incoming as PipelineGraph),
        id: safePipelineId,
        name:
          typeof incoming.name === 'string' && incoming.name.trim()
            ? incoming.name.trim()
            : existing.name || safePipelineId,
        version:
          typeof incoming.version === 'string' && incoming.version
            ? incoming.version
            : existing.version || '2.0.0',
        createdAt:
          typeof incoming.createdAt === 'string'
            ? incoming.createdAt
            : existing.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      const saved = savePipelineGraph(paths, safePipelineId, normalized);
      const siblings = getProjectAllPipelineGraphs(paths);
      const validation = validatePipelineGraph(saved, defaultModuleRegistry, {
        siblingPipelines: siblings,
      });
      res.json({ graph: saved, validation });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isNotFound = /not found|does not exist/i.test(msg);
      res.status(isNotFound ? 404 : 400).json({ error: msg });
    }
  });

  app.delete('/api/projects/:slug/pipelines/:pipelineId', async (req, res) => {
    try {
      const paths = resolveProjectPaths(settings.workspaceDir, req.params.slug);
      await ensureProjectMigrated(paths);
      await pipelineRunner.cancelActiveRunsForScopeAndWait(paths.slug, req.params.pipelineId);
      deleteProjectPipeline(paths, req.params.pipelineId);
      const project = await getProjectSummary(settings.workspaceDir, paths.slug);
      res.json({ ok: true, project });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:slug/pipelines/:pipelineId/duplicate', async (req, res) => {
    try {
      const paths = resolveProjectPaths(settings.workspaceDir, req.params.slug);
      await ensureProjectMigrated(paths);
      const { newId, newName } = (req.body || {}) as { newId?: string; newName?: string };
      const pipeline = duplicateProjectPipeline(paths, req.params.pipelineId, { newId, newName });
      const project = await getProjectSummary(settings.workspaceDir, paths.slug);
      res.status(201).json({ pipeline, project });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:slug/pipelines/:pipelineId/validate', async (req, res) => {
    try {
      const paths = resolveProjectPaths(settings.workspaceDir, req.params.slug);
      await ensureProjectMigrated(paths);
      const safePipelineId = sanitizePipelineId(req.params.pipelineId);
      const candidate = req.body?.graph
        ? ({ ...(req.body.graph as PipelineGraph), id: safePipelineId } as PipelineGraph)
        : getPipelineGraph(paths, safePipelineId);
      const siblings = getProjectAllPipelineGraphs(paths);
      const validation = validatePipelineGraph(candidate, defaultModuleRegistry, {
        siblingPipelines: siblings,
      });
      res.json({ validation });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/projects/:slug/pipelines/:pipelineId/export-dsl', async (req, res) => {
    try {
      const paths = resolveProjectPaths(settings.workspaceDir, req.params.slug);
      await ensureProjectMigrated(paths);
      const graph = getPipelineGraph(paths, req.params.pipelineId);
      const dsl = exportPipelineToDsl(graph);
      res.json({ dsl });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Pipeline Execution Controls
  app.post('/api/projects/:slug/pipelines/:pipelineId/run', async (req, res) => {
    try {
      const paths = resolveProjectPaths(settings.workspaceDir, req.params.slug);
      await ensureProjectMigrated(paths);
      const graph = getPipelineGraph(paths, req.params.pipelineId);
      const siblings = getProjectAllPipelineGraphs(paths);
      const { mode, targetNodeId, triggerInputs } = (req.body || {}) as {
        mode?: 'full' | 'single-node' | 'from-node';
        targetNodeId?: string;
        triggerInputs?: Record<string, unknown>;
      };

      const started = pipelineRunner.startRun({
        projectPaths: paths,
        pipelineId: req.params.pipelineId,
        graph,
        settings,
        mode: mode || 'full',
        targetNodeId,
        triggerInputs,
        siblingPipelines: siblings,
      });
      void started.promise.catch(() => {});

      res.status(202).json({ ok: true, runId: started.runId });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:slug/pipelines/:pipelineId/runs/:runId/resume', async (req, res) => {
    try {
      const paths = resolveProjectPaths(settings.workspaceDir, req.params.slug);
      await ensureProjectMigrated(paths);
      const graph = getPipelineGraph(paths, req.params.pipelineId);
      const siblings = getProjectAllPipelineGraphs(paths);
      const resumed = pipelineRunner.resumeRun({
        projectPaths: paths,
        pipelineId: req.params.pipelineId,
        runId: req.params.runId,
        graph,
        settings,
        siblingPipelines: siblings,
      });
      void resumed.promise.catch(() => {});
      res.status(202).json({ ok: true, runId: resumed.runId });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:slug/pipelines/:pipelineId/runs/:runId/cancel', async (req, res) => {
    try {
      const paths = resolveProjectPaths(settings.workspaceDir, req.params.slug);
      await ensureProjectMigrated(paths);
      const ok = pipelineRunner.cancelRun(paths, req.params.pipelineId, req.params.runId);
      res.json({ ok, runId: req.params.runId });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/projects/:slug/pipelines/:pipelineId/runs', async (req, res) => {
    try {
      const paths = resolveProjectPaths(settings.workspaceDir, req.params.slug);
      await ensureProjectMigrated(paths);
      const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
      const runs = pipelineRunner.listRuns(paths, req.params.pipelineId, limit);
      res.json({ runs });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/projects/:slug/pipelines/:pipelineId/runs/:runId', async (req, res) => {
    try {
      const paths = resolveProjectPaths(settings.workspaceDir, req.params.slug);
      await ensureProjectMigrated(paths);
      const run = pipelineRunner.getRun(paths, req.params.pipelineId, req.params.runId);
      if (!run) {
        res.status(404).json({ error: 'Run not found' });
        return;
      }
      res.json({ run });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // 6. Pipeline-Scoped Interactive Workbench Endpoints (Script / TTS / Storyboard / Render)
  app.put('/api/projects/:slug/pipelines/:pipelineId/workspace/script', async (req, res) => {
    try {
      const paths = resolveProjectPaths(settings.workspaceDir, req.params.slug);
      await ensureProjectMigrated(paths);
      getPipelineGraph(paths, req.params.pipelineId);
      const { pipelinePaths } = scopePathsToPipeline(paths, req.params.pipelineId);
      const { script } = req.body as { script: string };
      fs.mkdirSync(path.dirname(pipelinePaths.scriptFile), { recursive: true });
      fs.writeFileSync(pipelinePaths.scriptFile, script ?? '', 'utf8');
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:slug/pipelines/:pipelineId/workspace/tts', async (req, res) => {
    const jobId = crypto.randomUUID();
    try {
      const paths = resolveProjectPaths(settings.workspaceDir, req.params.slug);
      await ensureProjectMigrated(paths);
      getPipelineGraph(paths, req.params.pipelineId);
      const { scopedPaths } = scopePathsToPipeline(paths, req.params.pipelineId);
      const body = req.body as {
        provider?: AppSettings['tts']['defaultProvider'];
        voice?: string;
        speed?: number;
        silenceThresholdDb?: number;
        maxInternalPauseMs?: number;
        paragraphPauseMs?: number;
        sentencePauseMs?: number;
        forceRegenerate?: boolean;
      };
      const provider = body.provider || settings.tts.defaultProvider;
      const voice =
        body.voice ||
        (provider === 'edge'
          ? settings.tts.edge.voice
          : provider === 'doubao'
            ? settings.tts.doubao.voiceType
            : 'studio-warm-zh');

      const timeline = await runTtsPipeline(
        scopedPaths,
        {
          provider,
          voice,
          speed: body.speed ?? settings.tts.defaultSpeed,
          silenceThresholdDb: body.silenceThresholdDb ?? settings.tts.silenceThresholdDb,
          maxInternalPauseMs: body.maxInternalPauseMs ?? settings.tts.maxInternalPauseMs,
          paragraphPauseMs: body.paragraphPauseMs ?? settings.tts.paragraphPauseMs,
          sentencePauseMs: body.sentencePauseMs ?? settings.tts.sentencePauseMs,
          forceRegenerate: body.forceRegenerate,
          doubaoAppId: settings.tts.doubao.appId,
          doubaoAccessToken: settings.tts.doubao.accessToken,
          doubaoResourceId: settings.tts.doubao.resourceId,
          doubaoEndpoint: settings.tts.doubao.endpoint,
        },
        settings.ffmpeg,
        (stage, progress, message, level) => {
          hub.emitProgress({
            jobId,
            projectSlug: paths.slug,
            pipelineId: scopedPaths.pipelineId,
            kind: 'tts',
            stage,
            progress,
            message,
            level: level || 'info',
          });
        },
      );
      res.json({ timeline });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:slug/pipelines/:pipelineId/workspace/edit-plan/validate', async (req, res) => {
    try {
      const paths = resolveProjectPaths(settings.workspaceDir, req.params.slug);
      await ensureProjectMigrated(paths);
      const { pipelinePaths, scopedPaths } = scopePathsToPipeline(paths, req.params.pipelineId);
      const { editPlan, rawJson } = (req.body || {}) as { editPlan?: unknown; rawJson?: string };
      let candidate: unknown;
      if (typeof rawJson === 'string') {
        candidate = JSON.parse(rawJson);
      } else if (editPlan !== undefined) {
        candidate = editPlan;
      } else if (fs.existsSync(pipelinePaths.editPlanFile)) {
        candidate = JSON.parse(fs.readFileSync(pipelinePaths.editPlanFile, 'utf8'));
      } else {
        res.status(404).json({ error: 'edit_plan.json not found' });
        return;
      }
      const validation = validateEditPlan(scopedPaths, candidate);
      res.json(validation);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.put('/api/projects/:slug/pipelines/:pipelineId/workspace/edit-plan', async (req, res) => {
    try {
      const paths = resolveProjectPaths(settings.workspaceDir, req.params.slug);
      await ensureProjectMigrated(paths);
      getPipelineGraph(paths, req.params.pipelineId);
      const { pipelinePaths } = scopePathsToPipeline(paths, req.params.pipelineId);
      const { editPlan, rawJson } = req.body as { editPlan?: EditPlan; rawJson?: string };
      let serialized: string;
      let parsed: EditPlan;
      if (typeof rawJson === 'string') {
        parsed = JSON.parse(rawJson) as EditPlan;
        serialized = JSON.stringify(parsed, null, 2);
      } else if (editPlan) {
        parsed = editPlan;
        serialized = JSON.stringify(editPlan, null, 2);
      } else {
        res.status(400).json({ error: 'Missing editPlan or rawJson' });
        return;
      }
      fs.mkdirSync(path.dirname(pipelinePaths.editPlanFile), { recursive: true });
      fs.writeFileSync(pipelinePaths.editPlanFile, serialized, 'utf8');
      res.json({ editPlan: parsed, editPlanRaw: serialized });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:slug/pipelines/:pipelineId/workspace/ai/storyboard', async (req, res) => {
    try {
      const paths = resolveProjectPaths(settings.workspaceDir, req.params.slug);
      await ensureProjectMigrated(paths);
      getPipelineGraph(paths, req.params.pipelineId);
      const { pipelinePaths, scopedPaths } = scopePathsToPipeline(paths, req.params.pipelineId);
      const { instruction, theme, useLlm, profileId } = req.body as {
        instruction?: string;
        theme?: EditPlan['theme'];
        useLlm?: boolean;
        profileId?: string;
      };
      const snap = await createProjectSnapshot(
        paths,
        `Auto-snapshot before AI storyboard (${pipelinePaths.pipelineId})`,
      ).catch(() => null);
      const llmProfile = resolveLlmProfile(settings, profileId);
      const result = await generateAiEditPlan(scopedPaths, {
        apiKey: useLlm === false ? '' : llmProfile.apiKey,
        baseUrl: llmProfile.baseUrl,
        model: llmProfile.model,
        theme,
        instruction,
      });
      const serialized = JSON.stringify(result.plan, null, 2);
      fs.mkdirSync(path.dirname(pipelinePaths.editPlanFile), { recursive: true });
      fs.writeFileSync(pipelinePaths.editPlanFile, serialized, 'utf8');
      res.json({
        editPlan: result.plan,
        editPlanRaw: serialized,
        mode: result.mode,
        note: result.note,
        backupSnapshot: snap?.tag,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/projects/:slug/pipelines/:pipelineId/workspace/ai/agent-context', async (req, res) => {
    try {
      const paths = resolveProjectPaths(settings.workspaceDir, req.params.slug);
      await ensureProjectMigrated(paths);
      const { scopedPaths } = scopePathsToPipeline(paths, req.params.pipelineId);
      const prompt = buildAgentContextPrompt(scopedPaths);
      res.json({ prompt });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:slug/pipelines/:pipelineId/workspace/sync-studio', async (req, res) => {
    try {
      const paths = resolveProjectPaths(settings.workspaceDir, req.params.slug);
      await ensureProjectMigrated(paths);
      const { scopedPaths } = scopePathsToPipeline(paths, req.params.pipelineId);
      const synced = syncProjectForRemotionStudio(scopedPaths);
      const launch = Boolean(req.body?.launch);
      let studioUrl: string | undefined;

      if (launch) {
        if (studioProc && !studioProc.killed) studioProc.kill();
        const remotionDir = resolveRemotionPackageDir();
        const entry = path.join(remotionDir, 'src/registerRoot.ts');
        studioProc = spawn(
          process.platform === 'win32' ? 'npx.cmd' : 'npx',
          ['remotion', 'studio', entry, '--port', '3030'],
          {
            cwd: path.resolve(remotionDir, '../..'),
            stdio: 'ignore',
            detached: false,
          },
        );
        studioUrl = 'http://localhost:3030';
      }

      res.json({ synced, studioUrl });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:slug/pipelines/:pipelineId/workspace/render', async (req, res) => {
    const jobId = crypto.randomUUID();
    try {
      const paths = resolveProjectPaths(settings.workspaceDir, req.params.slug);
      await ensureProjectMigrated(paths);
      getPipelineGraph(paths, req.params.pipelineId);
      const { scopedPaths } = scopePathsToPipeline(paths, req.params.pipelineId);
      const { preset, outputName, crf, autoSnapshot } = req.body as {
        preset?: 'production' | 'draft';
        outputName?: string;
        crf?: number;
        autoSnapshot?: boolean;
      };
      const result = await renderProjectVideo(
        scopedPaths,
        { preset, outputName, crf, autoSnapshot },
        (stage, progress, message) => {
          hub.emitProgress({
            jobId,
            projectSlug: paths.slug,
            pipelineId: scopedPaths.pipelineId,
            kind: 'render',
            stage,
            progress,
            message,
            level: stage === 'done' ? 'success' : 'info',
          });
        },
      );
      res.json({ result });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      let safePipelineId = req.params.pipelineId;
      try {
        safePipelineId = sanitizePipelineId(req.params.pipelineId);
      } catch {
        // keep raw param if invalid
      }
      hub.emitProgress({
        jobId,
        projectSlug: req.params.slug,
        pipelineId: safePipelineId,
        kind: 'render',
        stage: 'error',
        progress: 1,
        message: msg,
        level: 'error',
      });
      res.status(500).json({ error: msg });
    }
  });

  // 7. Project Shared Assets Library & Enrichment Workshop
  const requireExistingProjectPaths = (slug: string) => {
    const paths = resolveProjectPaths(settings.workspaceDir, slug);
    if (!fs.existsSync(paths.root)) {
      throw new Error(`Project "${paths.slug}" does not exist.`);
    }
    return paths;
  };

  const upload = multer({
    storage: multer.diskStorage({
      destination: (req, _file, cb) => {
        try {
          const paths = requireExistingProjectPaths(String(req.params.slug));
          fs.mkdirSync(paths.assetsDir, { recursive: true });
          cb(null, paths.assetsDir);
        } catch (err) {
          cb(err as Error, '');
        }
      },
      filename: (_req, file, cb) => {
        const decoded = Buffer.from(file.originalname, 'latin1').toString('utf8');
        const safe = path.basename(decoded).replace(/[<>:"/\\|?*]+/g, '_');
        cb(null, safe || `asset-${Date.now()}`);
      },
    }),
    limits: { fileSize: 1024 * 1024 * 1024 },
  });

  app.post(
    '/api/projects/:slug/assets/upload',
    (req, res, next) => {
      try {
        requireExistingProjectPaths(String(req.params.slug));
        next();
      } catch (err) {
        res.status(404).json({ error: err instanceof Error ? err.message : String(err) });
      }
    },
    upload.array('files', 20),
    async (req, res) => {
      try {
        const paths = requireExistingProjectPaths(String(req.params.slug));
        const manifest = await inspectProjectAssets(paths, { thumbsPerVideo: 6 }, settings.ffmpeg);
        res.json({ manifest });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.post('/api/projects/:slug/assets/inspect', async (req, res) => {
    const jobId = crypto.randomUUID();
    try {
      const paths = requireExistingProjectPaths(req.params.slug);
      const thumbsPerVideo = Number(req.body?.thumbsPerVideo) || 6;
      const manifest = await inspectProjectAssets(
        paths,
        { thumbsPerVideo },
        settings.ffmpeg,
        (progress, message) => {
          hub.emitProgress({
            jobId,
            projectSlug: paths.slug,
            kind: 'inspect',
            stage: 'inspect',
            progress,
            message,
            level: progress >= 1 ? 'success' : 'info',
          });
        },
      );
      res.json({ manifest });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg.includes('does not exist') ? 404 : 500).json({ error: msg });
    }
  });

  app.delete('/api/projects/:slug/assets', async (req, res) => {
    try {
      const paths = requireExistingProjectPaths(req.params.slug);
      const relativePath = String(req.query.path || '');
      if (!relativePath.startsWith('assets/')) {
        res.status(400).json({ error: 'Can only delete files under assets/' });
        return;
      }
      const target = resolveSafeProjectFile(paths.root, relativePath);
      if (fs.existsSync(target) && fs.statSync(target).isFile()) {
        fs.unlinkSync(target);
      }
      const manifest = await inspectProjectAssets(paths, { thumbsPerVideo: 6 }, settings.ffmpeg);
      res.json({ manifest });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:slug/assets/import', async (req, res) => {
    try {
      const paths = requireExistingProjectPaths(req.params.slug);
      const imported = await importProjectAsset(paths, req.body as ImportAssetOptions, settings.ffmpeg);
      res.status(201).json(imported);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/tools/logos/search', (req, res) => {
    const q = String(req.query.q || '');
    res.json({ results: searchLocalLogos(q, 36) });
  });

  app.post('/api/projects/:slug/tools/fetch-logo', async (req, res) => {
    try {
      const paths = requireExistingProjectPaths(req.params.slug);
      const { queryOrUrl, name } = req.body as { queryOrUrl: string; name?: string };
      const fetched = await fetchAndSaveLogo(paths, queryOrUrl, name);
      const manifest = await inspectProjectAssets(paths, { thumbsPerVideo: 6 }, settings.ffmpeg);
      res.json({ fetched, manifest });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/tools/lottie/presets', (_req, res) => {
    res.json({ presets: LOTTIE_PRESETS });
  });

  app.post('/api/projects/:slug/tools/fetch-lottie', async (req, res) => {
    try {
      const paths = requireExistingProjectPaths(req.params.slug);
      const { presetOrUrl, name } = req.body as { presetOrUrl: string; name?: string };
      const fetched = await fetchAndSaveLottie(paths, presetOrUrl, name);
      const manifest = await inspectProjectAssets(paths, { thumbsPerVideo: 6 }, settings.ffmpeg);
      res.json({ fetched, manifest });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/tools/sfx/presets', (_req, res) => {
    res.json({ presets: SFX_PRESETS });
  });

  app.post('/api/projects/:slug/tools/generate-sfx', async (req, res) => {
    try {
      const paths = requireExistingProjectPaths(req.params.slug);
      const { presets } = req.body as { presets?: SfxPresetId[] };
      const generated = generateProjectSfx(paths, presets);
      const manifest = await inspectProjectAssets(paths, { thumbsPerVideo: 6 }, settings.ffmpeg);
      res.json({ generated, manifest });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // 8. Git Snapshots & Full / Single-File Rollback
  app.get('/api/projects/:slug/snapshots', async (req, res) => {
    try {
      const paths = requireExistingProjectPaths(req.params.slug);
      const snapshots = await listProjectSnapshots(paths);
      res.json({ snapshots });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg.includes('does not exist') ? 404 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:slug/snapshots', async (req, res) => {
    try {
      const paths = requireExistingProjectPaths(req.params.slug);
      const { note } = req.body as { note?: string };
      const snapshot = await createProjectSnapshot(paths, note?.trim() || 'Manual snapshot');
      const snapshots = await listProjectSnapshots(paths);
      res.status(201).json({ snapshot, snapshots });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg.includes('does not exist') ? 404 : 500).json({ error: msg });
    }
  });

  app.get('/api/projects/:slug/snapshots/:tag/diff', async (req, res) => {
    try {
      const paths = requireExistingProjectPaths(req.params.slug);
      const diff = await getSnapshotDiff(paths, req.params.tag);
      res.json(diff);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:slug/snapshots/:tag/restore', async (req, res) => {
    try {
      const paths = requireExistingProjectPaths(req.params.slug);
      const { filePath } = (req.body || {}) as { filePath?: string };
      if (filePath !== undefined && filePath !== '') {
        resolveSafeProjectFile(paths.root, filePath);
      }
      if (!(await snapshotTagExists(paths, req.params.tag))) {
        res.status(404).json({ error: `Snapshot tag not found: ${req.params.tag}` });
        return;
      }
      await pipelineRunner.cancelActiveRunsForScopeAndWait(paths.slug);
      const restored = await restoreProjectSnapshot(paths, req.params.tag, filePath);
      const snapshots = await listProjectSnapshots(paths);
      res.json({ restored, snapshots });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = /does not exist|not found/i.test(msg)
        ? 404
        : /invalid snapshot tag|unsafe/i.test(msg)
          ? 400
          : 500;
      res.status(status).json({ error: msg });
    }
  });

  // 9. External AI Agent Integration Hub (MCP + Skill Discovery & Installer)
  const buildAgentCtx = (req: Request) => {
    const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
    const proto = forwardedProto || req.protocol || 'http';
    const hostHeader = req.get('host');
    const httpBaseUrl = hostHeader ? `${proto}://${hostHeader}` : defaultServerUrlRef;
    return {
      settings,
      httpBaseUrl,
      actualPort: actualPortRef,
      fixedPortRequested: options.fixedPortRequested ?? null,
      portFallbackReason: options.portFallbackReason,
      isDesktop: options.isDesktop,
      electronExecutablePath: options.electronExecutablePath,
      mcpStdioScriptPath: options.mcpStdioScriptPath,
      skillSourceDir: options.skillSourceDir,
    };
  };

  app.get('/api/agent/info', (req, res) => {
    try {
      const info = getAgentIntegrationInfo(buildAgentCtx(req));
      res.json({
        info,
        activeMcpSessions: mcpHttp.getActiveSessionCount(),
        toolsCatalog: COODANCE_MCP_TOOLS_CATALOG,
        resourcesCatalog: COODANCE_MCP_RESOURCES_CATALOG,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/agent/install', (req, res) => {
    try {
      const result = installAgentIntegration(buildAgentCtx(req), req.body as InstallAgentOptions);
      const info = getAgentIntegrationInfo(buildAgentCtx(req));
      res.json({ result, info });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/agent/uninstall', (req, res) => {
    try {
      const { clientId, removeMcp, removeSkill } = req.body as {
        clientId: AgentClientId;
        removeMcp?: boolean;
        removeSkill?: boolean;
      };
      const result = uninstallAgentIntegration(clientId, { removeMcp, removeSkill });
      const info = getAgentIntegrationInfo(buildAgentCtx(req));
      res.json({ result, info });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/agent/skill/files', (_req, res) => {
    try {
      res.json(readSkillBundleFiles(options.skillSourceDir));
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/agent/skill.zip', (_req, res) => {
    try {
      const zipBuf = buildSkillZipBuffer(options.skillSourceDir);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="coodance-video-producer-skill.zip"');
      res.setHeader('Content-Length', String(zipBuf.length));
      res.send(zipBuf);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // 10. Safe Project File Streaming with HTTP Range Support
  app.get('/api/projects/:slug/files/*filePath', (req, res) => {
    try {
      const paths = resolveProjectPaths(settings.workspaceDir, String(req.params.slug));
      const rawParam = (req.params as Record<string, string | string[]>).filePath;
      const rel = Array.isArray(rawParam) ? rawParam.join('/') : String(rawParam || '');
      const fullPath = resolveSafeProjectFile(paths.root, rel);

      if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
        res.status(404).json({ error: 'File not found' });
        return;
      }

      const stat = fs.statSync(fullPath);
      const mime = getMimeType(fullPath);
      const range = req.headers.range;

      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'no-cache');

      if (req.query.download === '1') {
        res.setHeader(
          'Content-Disposition',
          `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(fullPath))}`,
        );
      }

      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
        if (!match || (!match[1] && !match[2])) {
          res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
          res.end();
          return;
        }
        let start: number;
        let end: number;
        if (!match[1] && match[2]) {
          const suffixLen = parseInt(match[2], 10);
          if (!Number.isFinite(suffixLen) || suffixLen <= 0 || stat.size === 0) {
            res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
            res.end();
            return;
          }
          start = Math.max(0, stat.size - suffixLen);
          end = stat.size - 1;
        } else {
          start = parseInt(match[1], 10);
          end = match[2] ? Math.min(stat.size - 1, parseInt(match[2], 10)) : stat.size - 1;
        }
        if (stat.size === 0 || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= stat.size) {
          res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
          res.end();
          return;
        }
        const chunkSize = end - start + 1;
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Content-Length': chunkSize,
          'Content-Type': mime,
        });
        fs.createReadStream(fullPath, { start, end }).pipe(res);
      } else {
        res.writeHead(200, {
          'Content-Length': stat.size,
          'Content-Type': mime,
        });
        fs.createReadStream(fullPath).pipe(res);
      }
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // 11. Serve built Web Frontend SPA if present
  const webDist = options.staticWebDir || resolveDefaultWebDist();
  if (webDist && fs.existsSync(webDist)) {
    app.use(express.static(webDist));
    app.get('*spaFallback', (req, res, next) => {
      if (
        req.path.startsWith('/api/') ||
        req.path.startsWith('/ws') ||
        req.path === '/mcp' ||
        req.path.startsWith('/mcp/')
      ) {
        next();
        return;
      }
      res.sendFile(path.join(webDist, 'index.html'));
    });
  }

  const host = options.host || process.env.COODANCE_HOST || '127.0.0.1';
  const port = options.port ?? (process.env.COODANCE_PORT ? Number(process.env.COODANCE_PORT) : 4170);

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(port, host, () => resolve());
  });

  const addr = httpServer.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  const url = `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${actualPort}`;
  actualPortRef = actualPort;
  defaultServerUrlRef = url;

  return {
    port: actualPort,
    host,
    url,
    close: async () => {
      await pipelineRunner.cancelAllActiveRunsAndWait();
      unsubscribeRunner();
      if (studioProc && !studioProc.killed) {
        studioProc.kill();
      }
      await mcpHttp.close().catch(() => {});
      await hub.close().catch(() => {});
      await Promise.race([
        new Promise<void>((resolve) => {
          httpServer.close(() => resolve());
          httpServer.closeIdleConnections?.();
          httpServer.closeAllConnections?.();
        }),
        new Promise<void>((resolve) => setTimeout(resolve, 2000)),
      ]);
    },
  };
}
