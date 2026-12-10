import fs from 'node:fs';
import path from 'node:path';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  AppSettings,
  AssetsManifest,
  EditPlan,
  LOTTIE_PRESETS,
  MODULE_CATEGORIES,
  PipelineGraph,
  PipelineRunEvent,
  PipelineRunner,
  ProgressEvent,
  SFX_PRESETS,
  SfxPresetId,
  createProjectPipeline,
  createProjectSnapshot,
  defaultModuleRegistry,
  defaultPipelineRunner,
  deleteCustomTemplate,
  deleteProjectPipeline,
  duplicateProjectPipeline,
  ensureProjectMigrated,
  exportPipelineToDsl,
  fetchAndSaveLogo,
  fetchAndSaveLottie,
  generateProjectSfx,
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
  listAllTemplates,
  listProjectSnapshots,
  listProjects,
  loadSettings,
  parseScriptText,
  readSkillBundleFiles,
  resolveProjectPaths,
  resolveSafeProjectFile,
  restoreProjectSnapshot,
  sanitizePipelineId,
  saveCustomTemplate,
  savePipelineGraph,
  scopePathsToPipeline,
  searchLocalLogos,
  seedDemoProject,
  snapshotTagExists,
  validateEditPlan,
  validatePipelineGraph,
} from '@coodance/core';

export interface CoodanceMcpServerDeps {
  getSettings?: () => AppSettings;
  pipelineRunner?: PipelineRunner;
  onProgress?: (ev: Omit<ProgressEvent, 'timestamp'>) => void;
  onPipelineEvent?: (ev: PipelineRunEvent) => void;
}

export interface McpCatalogItem {
  name: string;
  stage: 'project' | 'template' | 'pipeline' | 'run' | 'assets' | 'safety';
  title: string;
  description: string;
  guardrail?: string;
}

export const COODANCE_MCP_TOOLS_CATALOG: McpCatalogItem[] = [
  {
    name: 'coodance_manage_project',
    stage: 'project',
    title: '多流水线工程管理 (List / Get / Init / Demo / Delete)',
    description: '列出、查看、新建（指定模板或空白）或一键生成 10 镜官方宣传示例工程。',
  },
  {
    name: 'coodance_manage_templates',
    stage: 'template',
    title: '模块目录与流水线模板库 (Catalog / Templates / DSL)',
    description: '查看 14 类原子节点端口契约、官方与自定义模板，支持保存自定义模板与导入 DSL。',
  },
  {
    name: 'coodance_manage_pipeline',
    stage: 'pipeline',
    title: '多流水线图编排 (Create / Get / Update / Validate / Export DSL)',
    description: '在工程内新增多条流水线、编辑 DAG 节点连线与变量绑定、强校验拓扑环路与跨流水线引用。',
    guardrail: '强制图拓扑校验 + 跨流水线环检测 + 更新前自动快照',
  },
  {
    name: 'coodance_run_pipeline',
    stage: 'run',
    title: '异步触发/恢复/取消流水线 (Run / Resume / Cancel)',
    description: '支持全流程、单节点或从指定节点续跑，支持恢复处于人工审校断点 (waiting_review) 的任务。',
    guardrail: '异步防超时 + 付费 TTS / AI 素材成本护栏保护',
  },
  {
    name: 'coodance_get_run_status',
    stage: 'run',
    title: '查询运行状态与节点产出 (Run Status & Logs)',
    description: '按 runId 或流水线查询运行状态、各节点耗时/产出/审校断点及最终 MP4 路径。',
  },
  {
    name: 'coodance_edit_pipeline_artifact',
    stage: 'pipeline',
    title: '读写流水线活产物 (Script & EditPlan)',
    description: '直接读取或写入指定流水线工作区的 script.txt 与强校验 edit_plan.json。',
    guardrail: 'edit_plan.json 写前强校验门禁 + 自动 Git 快照',
  },
  {
    name: 'coodance_manage_assets',
    stage: 'assets',
    title: '工程共享素材库管理 (Import / Enrich / Inspect)',
    description: '导入外部图片/视频/SVG/Lottie/Base64/URL，拉取 Logo/Lottie/DSP 音效，执行 FFprobe 抽帧。',
    guardrail: '防目录穿越 + 大小上限 + 共享给工程内全部流水线',
  },
  {
    name: 'coodance_manage_snapshot',
    stage: 'safety',
    title: '工程级 Git 快照与精准回退 (Snapshot / Diff / Restore)',
    description: '列出、创建、对比 Diff 或回退整库/单文件 Git 快照（覆盖前自动备份）。',
  },
];

export const COODANCE_MCP_RESOURCES_CATALOG = [
  {
    uri: 'coodance://workspace/projects',
    name: 'Workspace Projects & Pipelines',
    description: '当前工作区所有工程及其多条流水线状态摘要',
  },
  {
    uri: 'coodance://catalog/modules-and-templates',
    name: 'Modules & Templates Catalog',
    description: '14 类原子节点 Schema、端口定义、配置字段与全部官方/用户模板清单',
  },
  {
    uri: 'coodance://schemas/pipeline-dsl',
    name: 'Pipeline DSL & EditPlan Schema',
    description: 'coodance-pipeline/v2 DSL 规范、变量表达式语法与 edit_plan.json 分镜规范',
  },
  {
    uri: 'coodance://project/{slug}/pipeline/{pipelineId}/context',
    name: 'Pipeline Live Context',
    description: '指定工程与流水线的 DAG 图、节点状态、口播脚本、配音时间轴、共享素材与分镜方案',
  },
  {
    uri: 'coodance://skill/guide',
    name: 'CooDance v2 Producer Skill Guide',
    description: '面向外部 AI Agent 的模块化流水线编导规范文档 (SKILL.md)',
  },
];

function jsonText(data: unknown, isError = false) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

export function createCoodanceMcpServer(deps: CoodanceMcpServerDeps = {}): McpServer {
  const getSettings = deps.getSettings || (() => loadSettings());
  const runner = deps.pipelineRunner || defaultPipelineRunner;

  const server = new McpServer({
    name: 'coodance-studio',
    version: '2.0.0',
  });

  // 1. Project Management
  server.tool(
    'coodance_manage_project',
    'Manage CooDance multi-pipeline video projects (list, get, init, demo, delete).',
    {
      action: z.enum(['list', 'get', 'init', 'demo', 'delete']),
      slug: z.string().optional(),
      title: z.string().optional(),
      description: z.string().optional(),
      theme: z.enum(['obsidian-studio', 'ivory-editorial', 'cyber-emerald']).optional(),
      templateId: z.string().optional().describe('Template ID for initial pipeline (default: classic-code-as-video, or ai-topic-to-video, or blank)'),
      pipelineName: z.string().optional(),
    },
    async (args) => {
      try {
        const settings = getSettings();
        if (args.action === 'list') {
          const projects = await listProjects(settings.workspaceDir);
          return jsonText({ workspaceDir: settings.workspaceDir, projects });
        }

        if (!args.slug?.trim()) {
          return jsonText({ error: `slug is required for action "${args.action}".` }, true);
        }

        if (args.action === 'get') {
          const summary = await getProjectSummary(settings.workspaceDir, args.slug);
          return jsonText({ project: summary });
        }

        if (args.action === 'init') {
          const paths = await initProject(settings.workspaceDir, args.slug, {
            title: args.title,
            description: args.description,
            theme: args.theme,
            templateId: args.templateId,
            pipelineName: args.pipelineName,
          });
          const summary = await getProjectSummary(settings.workspaceDir, paths.slug);
          return jsonText({ ok: true, project: summary });
        }

        if (args.action === 'demo') {
          const paths = await seedDemoProject(settings.workspaceDir, args.slug, settings.ffmpeg);
          const summary = await getProjectSummary(settings.workspaceDir, paths.slug);
          return jsonText({ ok: true, project: summary });
        }

        const paths = resolveProjectPaths(settings.workspaceDir, args.slug);
        await runner.cancelActiveRunsForScopeAndWait(paths.slug);
        if (fs.existsSync(paths.root)) {
          fs.rmSync(paths.root, { recursive: true, force: true });
        }
        return jsonText({ ok: true, deleted: paths.slug });
      } catch (err) {
        return jsonText({ error: err instanceof Error ? err.message : String(err) }, true);
      }
    },
  );

  // 2. Templates & Module Catalog
  server.tool(
    'coodance_manage_templates',
    'Inspect the 14 atomic node modules, list/get official & custom pipeline templates, save a custom template, or import/delete DSL templates.',
    {
      action: z.enum(['list_modules', 'list', 'get', 'save', 'import_dsl', 'delete']),
      templateId: z.string().optional(),
      projectSlug: z.string().optional().describe('Source project slug when saving a pipeline as template'),
      pipelineId: z.string().optional().describe('Source pipeline id when saving as template'),
      name: z.string().optional(),
      description: z.string().optional(),
      tags: z.array(z.string()).optional(),
      dslJson: z.string().optional(),
    },
    async (args) => {
      try {
        const settings = getSettings();
        if (args.action === 'list_modules') {
          return jsonText({
            categories: MODULE_CATEGORIES,
            modules: defaultModuleRegistry.listCatalog(),
          });
        }
        if (args.action === 'list') {
          const templates = listAllTemplates().map((t) => ({
            id: t.id,
            name: t.name,
            nameEn: t.nameEn,
            description: t.description,
            category: t.category,
            tags: t.tags,
            nodeCount: t.graph.nodes.length,
            edgeCount: t.graph.edges.length,
          }));
          return jsonText({ templates });
        }
        if (args.action === 'get') {
          if (!args.templateId) return jsonText({ error: 'templateId is required.' }, true);
          const tpl = getTemplateById(args.templateId);
          if (!tpl) return jsonText({ error: `Template not found: ${args.templateId}` }, true);
          return jsonText({ template: tpl });
        }
        if (args.action === 'save') {
          if (!args.projectSlug || !args.pipelineId || !args.name) {
            return jsonText({ error: 'projectSlug, pipelineId, and name are required to save template.' }, true);
          }
          const paths = resolveProjectPaths(settings.workspaceDir, args.projectSlug);
          await ensureProjectMigrated(paths);
          const graph = getPipelineGraph(paths, args.pipelineId);
          const saved = saveCustomTemplate({
            name: args.name,
            description: args.description,
            tags: args.tags,
            graph,
          });
          return jsonText({ ok: true, template: saved });
        }
        if (args.action === 'import_dsl') {
          if (!args.dslJson) return jsonText({ error: 'dslJson is required.' }, true);
          const saved = importTemplateFromDsl(args.dslJson, args.name);
          return jsonText({ ok: true, template: saved });
        }
        if (!args.templateId) return jsonText({ error: 'templateId is required for delete.' }, true);
        const deleted = deleteCustomTemplate(args.templateId);
        return jsonText({ ok: deleted, templateId: args.templateId });
      } catch (err) {
        return jsonText({ error: err instanceof Error ? err.message : String(err) }, true);
      }
    },
  );

  // 3. Multi-Pipeline Graph Management
  server.tool(
    'coodance_manage_pipeline',
    'Create, inspect, update, validate, duplicate, export DSL, or delete pipelines inside a project (a project supports multiple parallel pipelines).',
    {
      action: z.enum(['list', 'get', 'create', 'update', 'validate', 'duplicate', 'export_dsl', 'delete']),
      projectSlug: z.string(),
      pipelineId: z.string().optional(),
      name: z.string().optional(),
      description: z.string().optional(),
      templateId: z.string().optional(),
      blank: z.boolean().optional(),
      dslJson: z.string().optional(),
      graphJson: z.string().optional().describe('Full PipelineGraph JSON when action="update" or "validate"'),
      topic: z.string().optional(),
      theme: z.enum(['obsidian-studio', 'ivory-editorial', 'cyber-emerald']).optional(),
    },
    async (args) => {
      try {
        const settings = getSettings();
        const paths = resolveProjectPaths(settings.workspaceDir, args.projectSlug);
        await ensureProjectMigrated(paths);

        if (args.action === 'list') {
          const summary = await getProjectSummary(settings.workspaceDir, paths.slug);
          return jsonText({ projectSlug: paths.slug, pipelines: summary.pipelines });
        }

        if (args.action === 'create') {
          const created = createProjectPipeline(paths, {
            id: args.pipelineId,
            name: args.name || '新建视频流水线',
            description: args.description,
            templateId: args.templateId,
            blank: args.blank,
            dsl: args.dslJson,
            topic: args.topic,
            theme: args.theme,
          });
          return jsonText({ ok: true, pipeline: created });
        }

        const targetId = sanitizePipelineId(args.pipelineId || 'default');

        if (args.action === 'get') {
          const data = getPipelineWorkspaceData(paths, targetId);
          return jsonText({
            summary: data.summary,
            graph: data.graph,
            state: data.state,
            renders: data.renders,
          });
        }

        if (args.action === 'validate') {
          const candidate: PipelineGraph = args.graphJson
            ? { ...(JSON.parse(args.graphJson) as PipelineGraph), id: targetId }
            : getPipelineGraph(paths, targetId);
          const siblings = getProjectAllPipelineGraphs(paths);
          const validation = validatePipelineGraph(candidate, defaultModuleRegistry, {
            siblingPipelines: siblings,
          });
          return jsonText({ validation });
        }

        if (args.action === 'update') {
          if (!args.graphJson) {
            return jsonText({ error: 'graphJson is required for action="update".' }, true);
          }
          // Verify pipeline exists before updating (use action="create" to create a new pipeline)
          const existing = getPipelineGraph(paths, targetId);
          const parsedIncoming = JSON.parse(args.graphJson) as Partial<PipelineGraph>;
          const incoming: PipelineGraph = {
            ...(parsedIncoming as PipelineGraph),
            id: targetId,
            name:
              typeof parsedIncoming.name === 'string' && parsedIncoming.name.trim()
                ? parsedIncoming.name.trim()
                : existing.name || targetId,
            version:
              typeof parsedIncoming.version === 'string' && parsedIncoming.version
                ? parsedIncoming.version
                : existing.version || '2.0.0',
            createdAt:
              typeof parsedIncoming.createdAt === 'string'
                ? parsedIncoming.createdAt
                : existing.createdAt || new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
          const siblings = getProjectAllPipelineGraphs(paths);
          const validation = validatePipelineGraph(incoming, defaultModuleRegistry, {
            siblingPipelines: siblings,
          });
          if (!validation.valid) {
            return jsonText({ error: 'Pipeline graph validation failed', validation }, true);
          }
          if (settings.mcp.autoSnapshotOnAgentWrite) {
            await createProjectSnapshot(paths, `Auto-snapshot before MCP pipeline update (${targetId})`).catch(() => {});
          }
          const saved = savePipelineGraph(paths, targetId, incoming);
          return jsonText({ ok: true, pipeline: saved, validation });
        }

        if (args.action === 'duplicate') {
          const duplicated = duplicateProjectPipeline(paths, targetId, {
            newName: args.name,
          });
          return jsonText({ ok: true, pipeline: duplicated });
        }

        if (args.action === 'export_dsl') {
          const graph = getPipelineGraph(paths, targetId);
          const dsl = exportPipelineToDsl(graph);
          return jsonText({ dsl });
        }

        await runner.cancelActiveRunsForScopeAndWait(paths.slug, targetId);
        const nextManifest = deleteProjectPipeline(paths, targetId);
        return jsonText({ ok: true, remainingPipelines: nextManifest.pipelines });
      } catch (err) {
        return jsonText({ error: err instanceof Error ? err.message : String(err) }, true);
      }
    },
  );

  // 4. Asynchronous Pipeline Execution Control
  server.tool(
    'coodance_run_pipeline',
    'Start, resume (from waiting_review breakpoint), or cancel an asynchronous pipeline execution. Returns runId immediately; poll with coodance_get_run_status.',
    {
      action: z.enum(['run', 'resume', 'cancel']).default('run'),
      projectSlug: z.string(),
      pipelineId: z.string().default('default'),
      mode: z.enum(['full', 'single-node', 'from-node']).default('full'),
      targetNodeId: z.string().optional(),
      runId: z.string().optional().describe('Required when action is "resume" or "cancel"'),
      inputsJson: z.string().optional().describe('Optional JSON object of trigger inputs overriding Start node variables'),
    },
    async (args) => {
      try {
        const settings = getSettings();
        const paths = resolveProjectPaths(settings.workspaceDir, args.projectSlug);
        await ensureProjectMigrated(paths);
        const graph = getPipelineGraph(paths, args.pipelineId);
        const siblings = getProjectAllPipelineGraphs(paths);

        if (args.action === 'cancel') {
          if (!args.runId) return jsonText({ error: 'runId is required for cancel.' }, true);
          const ok = runner.cancelRun(paths, args.pipelineId, args.runId);
          return jsonText({ ok, runId: args.runId });
        }

        if (args.action === 'resume') {
          if (!args.runId) return jsonText({ error: 'runId is required for resume.' }, true);
          const started = runner.resumeRun({
            projectPaths: paths,
            pipelineId: args.pipelineId,
            runId: args.runId,
            graph,
            settings,
            fromAgent: true,
            siblingPipelines: siblings,
            onEvent: (ev) => {
              deps.onPipelineEvent?.(ev);
              deps.onProgress?.({
                jobId: ev.runId,
                projectSlug: ev.projectSlug,
                pipelineId: ev.pipelineId,
                runId: ev.runId,
                nodeId: ev.nodeId,
                kind: 'pipeline',
                stage: ev.stage || ev.type,
                progress: ev.progress ?? (ev.type === 'run-completed' ? 1 : 0.5),
                message: ev.message,
                level: ev.level || 'info',
              });
            },
          });
          void started.promise.catch(() => {});
          return jsonText({ ok: true, runId: started.runId, status: 'running' });
        }

        const triggerInputs = args.inputsJson
          ? (JSON.parse(args.inputsJson) as Record<string, unknown>)
          : undefined;
        const started = runner.startRun({
          projectPaths: paths,
          pipelineId: args.pipelineId,
          graph,
          settings,
          mode: args.mode,
          targetNodeId: args.targetNodeId,
          triggerInputs,
          fromAgent: true,
          siblingPipelines: siblings,
          onEvent: (ev) => {
            deps.onPipelineEvent?.(ev);
            deps.onProgress?.({
              jobId: ev.runId,
              projectSlug: ev.projectSlug,
              pipelineId: ev.pipelineId,
              runId: ev.runId,
              nodeId: ev.nodeId,
              kind: 'pipeline',
              stage: ev.stage || ev.type,
              progress: ev.progress ?? (ev.type === 'run-completed' ? 1 : 0.5),
              message: ev.message,
              level: ev.level || 'info',
            });
          },
        });
        void started.promise.catch(() => {});
        return jsonText({ ok: true, runId: started.runId, status: 'running' });
      } catch (err) {
        return jsonText({ error: err instanceof Error ? err.message : String(err) }, true);
      }
    },
  );

  // 5. Poll Run Status & Logs
  server.tool(
    'coodance_get_run_status',
    'Get detailed status, node states, outputs, pause/review info, and logs for a pipeline run (or list recent runs).',
    {
      projectSlug: z.string(),
      pipelineId: z.string().default('default'),
      runId: z.string().optional(),
      limit: z.number().int().min(1).max(30).default(10),
    },
    async (args) => {
      try {
        const settings = getSettings();
        const paths = resolveProjectPaths(settings.workspaceDir, args.projectSlug);
        await ensureProjectMigrated(paths);

        if (args.runId) {
          const run = runner.getRun(paths, args.pipelineId, args.runId);
          if (!run) return jsonText({ error: `Run "${args.runId}" not found.` }, true);
          return jsonText({ run });
        }

        const runs = runner.listRuns(paths, args.pipelineId, args.limit);
        return jsonText({ runs });
      } catch (err) {
        return jsonText({ error: err instanceof Error ? err.message : String(err) }, true);
      }
    },
  );

  // 6. Direct Pipeline Artifact Editor (Script & EditPlan with strict validation gate)
  server.tool(
    'coodance_edit_pipeline_artifact',
    'Read or update script.txt and strictly validated edit_plan.json inside a specific pipeline workspace.',
    {
      action: z.enum(['read_script', 'write_script', 'validate_edit_plan', 'write_edit_plan']),
      projectSlug: z.string(),
      pipelineId: z.string().default('default'),
      scriptContent: z.string().optional(),
      editPlanJson: z.string().optional(),
    },
    async (args) => {
      try {
        const settings = getSettings();
        const paths = resolveProjectPaths(settings.workspaceDir, args.projectSlug);
        await ensureProjectMigrated(paths);
        // Verify target pipeline exists before reading or writing workspace artifacts
        getPipelineGraph(paths, args.pipelineId);
        const { pipelinePaths, scopedPaths } = scopePathsToPipeline(paths, args.pipelineId);

        if (args.action === 'read_script') {
          const script = fs.existsSync(pipelinePaths.scriptFile)
            ? fs.readFileSync(pipelinePaths.scriptFile, 'utf8')
            : '';
          return jsonText({ script, sentences: parseScriptText(script) });
        }

        if (args.action === 'write_script') {
          if (args.scriptContent === undefined) {
            return jsonText({ error: 'scriptContent is required.' }, true);
          }
          if (settings.mcp.autoSnapshotOnAgentWrite) {
            await createProjectSnapshot(paths, `Auto-snapshot before MCP script update (${args.pipelineId})`).catch(() => {});
          }
          fs.mkdirSync(path.dirname(pipelinePaths.scriptFile), { recursive: true });
          fs.writeFileSync(pipelinePaths.scriptFile, args.scriptContent, 'utf8');
          const sentences = parseScriptText(args.scriptContent);
          return jsonText({ ok: true, sentenceCount: sentences.length });
        }

        const candidate = args.editPlanJson
          ? JSON.parse(args.editPlanJson)
          : fs.existsSync(pipelinePaths.editPlanFile)
            ? JSON.parse(fs.readFileSync(pipelinePaths.editPlanFile, 'utf8'))
            : null;
        if (!candidate) {
          return jsonText({ error: 'editPlanJson not provided and workspace edit_plan.json missing.' }, true);
        }

        const validation = validateEditPlan(scopedPaths, candidate);
        if (args.action === 'validate_edit_plan') {
          return jsonText({ validation });
        }

        if (!validation.valid) {
          return jsonText(
            {
              error: 'EditPlan validation failed; file was NOT written.',
              validation,
            },
            true,
          );
        }

        if (settings.mcp.autoSnapshotOnAgentWrite) {
          await createProjectSnapshot(paths, `Auto-snapshot before MCP edit_plan update (${args.pipelineId})`).catch(() => {});
        }
        const plan = (validation.normalizedPlan || candidate) as EditPlan;
        fs.mkdirSync(path.dirname(pipelinePaths.editPlanFile), { recursive: true });
        fs.writeFileSync(pipelinePaths.editPlanFile, JSON.stringify(plan, null, 2), 'utf8');
        return jsonText({ ok: true, validation });
      } catch (err) {
        return jsonText({ error: err instanceof Error ? err.message : String(err) }, true);
      }
    },
  );

  // 7. Shared Project Asset Library Management
  server.tool(
    'coodance_manage_assets',
    'Manage the shared project asset library (import external files/URLs/Base64/SVG, fetch logos/Lottie/DSP SFX, search logos, or run FFprobe inspect).',
    {
      action: z.enum(['inspect', 'import', 'enrich_logo', 'enrich_lottie', 'enrich_sfx', 'search_logos']),
      projectSlug: z.string().optional(),
      query: z.string().optional(),
      name: z.string().optional(),
      sfxPresets: z.array(z.string()).optional(),
      sourceType: z.enum(['localPath', 'url', 'base64', 'text']).optional(),
      filename: z.string().optional(),
      category: z.enum(['auto', 'media', 'logos', 'lottie', 'sfx', 'ai-images', 'ai-videos']).optional(),
      localPath: z.string().optional(),
      url: z.string().optional(),
      base64: z.string().optional(),
      content: z.string().optional(),
      thumbsPerVideo: z.number().int().min(2).max(16).default(6),
    },
    async (args) => {
      try {
        const settings = getSettings();
        if (args.action === 'search_logos') {
          return jsonText({
            logos: searchLocalLogos(args.query || '', 30),
            lottiePresets: LOTTIE_PRESETS,
            sfxPresets: SFX_PRESETS,
          });
        }

        if (!args.projectSlug) {
          return jsonText({ error: 'projectSlug is required.' }, true);
        }
        const paths = resolveProjectPaths(settings.workspaceDir, args.projectSlug);
        await ensureProjectMigrated(paths);

        if (args.action === 'inspect') {
          const manifest = await inspectProjectAssets(
            paths,
            { thumbsPerVideo: args.thumbsPerVideo },
            settings.ffmpeg,
          );
          return jsonText({ manifest });
        }

        if (args.action === 'import') {
          if (!args.sourceType || !args.filename) {
            return jsonText({ error: 'sourceType and filename are required for import.' }, true);
          }
          const result = await importProjectAsset(
            paths,
            {
              sourceType: args.sourceType,
              filename: args.filename,
              category: args.category,
              localPath: args.localPath,
              url: args.url,
              base64: args.base64,
              content: args.content,
              autoInspect: true,
              thumbsPerVideo: args.thumbsPerVideo,
            },
            settings.ffmpeg,
          );
          return jsonText({ ok: true, imported: result });
        }

        if (args.action === 'enrich_logo') {
          if (!args.query) return jsonText({ error: 'query (keyword or URL) is required.' }, true);
          const fetched = await fetchAndSaveLogo(paths, args.query, args.name);
          const manifest = await inspectProjectAssets(paths, { thumbsPerVideo: 6 }, settings.ffmpeg);
          return jsonText({ ok: true, fetched, assetCount: manifest.assets.length });
        }

        if (args.action === 'enrich_lottie') {
          if (!args.query) return jsonText({ error: 'query (preset id or URL) is required.' }, true);
          const fetched = await fetchAndSaveLottie(paths, args.query, args.name);
          const manifest = await inspectProjectAssets(paths, { thumbsPerVideo: 6 }, settings.ffmpeg);
          return jsonText({ ok: true, fetched, assetCount: manifest.assets.length });
        }

        const generated = generateProjectSfx(paths, args.sfxPresets as SfxPresetId[] | undefined);
        const manifest = await inspectProjectAssets(paths, { thumbsPerVideo: 6 }, settings.ffmpeg);
        return jsonText({ ok: true, generated, assetCount: manifest.assets.length });
      } catch (err) {
        return jsonText({ error: err instanceof Error ? err.message : String(err) }, true);
      }
    },
  );

  // 8. Project Git Snapshots
  server.tool(
    'coodance_manage_snapshot',
    'List, create, diff, or restore project-level Git snapshots (full repo or single file).',
    {
      action: z.enum(['list', 'create', 'diff', 'restore']),
      projectSlug: z.string(),
      note: z.string().optional(),
      tag: z.string().optional(),
      filePath: z.string().optional(),
    },
    async (args) => {
      try {
        const settings = getSettings();
        const paths = resolveProjectPaths(settings.workspaceDir, args.projectSlug);
        await ensureProjectMigrated(paths);

        if (args.action === 'list') {
          return jsonText({ snapshots: await listProjectSnapshots(paths) });
        }
        if (args.action === 'create') {
          const snapshot = await createProjectSnapshot(paths, args.note || 'MCP snapshot');
          return jsonText({ ok: true, snapshot });
        }
        if (!args.tag) return jsonText({ error: 'tag is required.' }, true);
        if (args.action === 'diff') {
          return jsonText(await getSnapshotDiff(paths, args.tag));
        }
        if (args.filePath !== undefined && args.filePath !== '') {
          resolveSafeProjectFile(paths.root, args.filePath);
        }
        if (!(await snapshotTagExists(paths, args.tag))) {
          return jsonText({ error: `Snapshot tag not found: ${args.tag}` }, true);
        }
        await runner.cancelActiveRunsForScopeAndWait(paths.slug);
        return jsonText(await restoreProjectSnapshot(paths, args.tag, args.filePath));
      } catch (err) {
        return jsonText({ error: err instanceof Error ? err.message : String(err) }, true);
      }
    },
  );

  // Resources
  server.resource(
    'workspace-projects',
    'coodance://workspace/projects',
    { description: 'Workspace projects & multi-pipeline summaries', mimeType: 'application/json' },
    async (uri) => {
      const settings = getSettings();
      const projects = await listProjects(settings.workspaceDir);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify({ workspaceDir: settings.workspaceDir, projects }, null, 2),
          },
        ],
      };
    },
  );

  server.resource(
    'modules-and-templates',
    'coodance://catalog/modules-and-templates',
    { description: 'All 14 atomic node definitions and official/custom templates', mimeType: 'application/json' },
    async (uri) => {
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(
              {
                categories: MODULE_CATEGORIES,
                modules: defaultModuleRegistry.listCatalog(),
                templates: listAllTemplates(),
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  server.resource(
    'pipeline-dsl-schema',
    'coodance://schemas/pipeline-dsl',
    { description: 'CooDance v2 Pipeline DSL specification and variable syntax', mimeType: 'application/json' },
    async (uri) => {
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(
              {
                schemaVersion: 'coodance-pipeline/v2',
                variableSyntax: [
                  '{{nodeId.outputKey}} — upstream node output value',
                  '{{item}} / {{item.note}} / {{index}} — inside control.iterator sub-flow child nodes',
                  '{{pipeline.<otherPipelineId>.<outputKey>}} — cross-pipeline output reference inside the same project',
                  '{{trigger.<key>}} — runtime trigger input parameter',
                ],
                nodeTypes: defaultModuleRegistry.listCatalog().map((m) => ({
                  type: m.type,
                  category: m.category,
                  title: m.title,
                  inputs: m.inputs.map((i) => `${i.key}:${i.type}`),
                  outputs: m.outputs.map((o) => `${o.key}:${o.type}`),
                })),
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  server.resource(
    'pipeline-context',
    new ResourceTemplate('coodance://project/{slug}/pipeline/{pipelineId}/context', { list: undefined }),
    { description: 'Live DAG graph, state, script, timeline, shared assets, and edit plan for a pipeline', mimeType: 'application/json' },
    async (uri, vars) => {
      const settings = getSettings();
      const slug = String(vars.slug || '');
      const pipelineId = String(vars.pipelineId || 'default');
      const paths = resolveProjectPaths(settings.workspaceDir, slug);
      await ensureProjectMigrated(paths);
      const data = getPipelineWorkspaceData(paths, pipelineId);
      let manifest: AssetsManifest | null = null;
      if (fs.existsSync(paths.assetsManifestFile)) {
        try {
          manifest = JSON.parse(fs.readFileSync(paths.assetsManifestFile, 'utf8')) as AssetsManifest;
        } catch {
          manifest = null;
        }
      }
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(
              {
                projectSlug: slug,
                pipelineId,
                summary: data.summary,
                graph: data.graph,
                state: data.state,
                script: data.script,
                timeline: data.timeline,
                editPlan: data.editPlan,
                sharedAssets: manifest?.assets || [],
                renders: data.renders,
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  server.resource(
    'skill-guide',
    'coodance://skill/guide',
    { description: 'CooDance v2 Producer Skill Guide (SKILL.md)', mimeType: 'text/markdown' },
    async (uri) => {
      const bundle = readSkillBundleFiles();
      const skillMd = bundle.files.find((f) => f.relativePath === 'SKILL.md')?.content || '';
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'text/markdown',
            text: skillMd || '# CooDance v2 Modular Pipeline Skill Guide',
          },
        ],
      };
    },
  );

  return server;
}
