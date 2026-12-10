import fs from 'node:fs';
import path from 'node:path';
import {
  AssetsManifest,
  AudioTimeline,
  EditPlan,
  PipelineGraph,
  PipelineSummary,
  ProjectManifest,
  ProjectSummary,
  TtsRunOptions,
  VideoThemeId,
} from '../types/index.js';
import {
  ProjectPaths,
  ensurePipelineDirs,
  ensureProjectDirs,
  resolvePipelinePaths,
  resolveProjectPaths,
  sanitizePipelineId,
  scopePathsToPipeline,
  toPosixPath,
} from '../infra/paths.js';
import { createProjectSnapshot, ensureProjectGitRepo, listProjectSnapshots } from '../infra/snapshot.js';
import { runFfmpeg } from '../infra/ffmpeg.js';
import { runTtsPipeline, TtsProgressCallback } from '../modules/voice/ttsPipeline.js';
import { inspectProjectAssets } from '../modules/media/inspectAssets.js';
import { fetchAndSaveLogo } from '../modules/media/fetchLogo.js';
import { fetchAndSaveLottie } from '../modules/media/fetchLottie.js';
import { generateProjectSfx } from '../modules/media/generateSfx.js';
import {
  CLASSIC_TEMPLATE_ID,
  buildBlankPipelineGraph,
  getTemplateById,
  instantiateGraphFromTemplate,
  parseAndValidatePipelineDsl,
} from '../templates/index.js';
import {
  createInitialPipelineState,
  listPipelineRunRecords,
  loadPipelineState,
  savePipelineState,
} from '../engine/stateStore.js';
import { ensureProjectMigrated, isLegacyFlatProject } from './migration.js';
import {
  DEMO_DEFAULT_SPEED,
  DEMO_DEFAULT_VOICE,
  PROMO_DEMO_SCRIPT,
  buildPromoDemoEditPlan,
  copyBundledDemoAudio,
  copyBundledDemoMedia,
} from './demoAssets.js';

const DEFAULT_SCRIPT = `# 开场标题：引出主题
欢迎来到 CooDance v2 模块化视频工作台，文案、语音、AI 素材与剪辑全部以卡片式流水线自由编排。

# 核心演示：多分支并行与气口自动裁切
写好口播脚本后，配音合成与素材工坊自动并行推进，逐句 SHA-256 哈希缓存并 10 毫秒 RMS 裁切气口。

# 架构亮点：多流水线协同与 5 轨精剪工作台
同一工程支持同时运行多条流水线作业，关键节点可配置人工审校断点，随时展开 5 轨时间轴精调。

# 总结收尾：模板复用与一键渲染导出
支持将任意流水线保存为全局模板或导出 DSL，自动打 Git 快照，一键渲染高质量 MP4 成片。
`;

export interface InitProjectOptions {
  title?: string;
  description?: string;
  theme?: VideoThemeId;
  templateId?: string;
  pipelineId?: string;
  pipelineName?: string;
  scriptContent?: string;
}

export interface CreatePipelineOptions {
  id?: string;
  name: string;
  description?: string;
  templateId?: string;
  dsl?: string | unknown;
  blank?: boolean;
  theme?: VideoThemeId;
  topic?: string;
  initialScript?: string;
}

export interface SeedDemoOptions {
  tts?: TtsRunOptions;
  onProgress?: TtsProgressCallback;
  demoAssetsDir?: string;
}

function buildStarterEditPlan(title: string, theme: VideoThemeId): EditPlan {
  return {
    version: '1.0.0',
    theme,
    videoMeta: {
      title,
      subtitle: 'Code-as-Video Modular Pipeline Production',
      width: 1920,
      height: 1080,
      fps: 60,
    },
    subtitleStyle: {
      enabled: true,
      position: 'bottom',
      fontSize: 44,
      maxCharsPerLine: 22,
      highlightActive: true,
    },
    chapters: [
      { id: 'ch-1', title: '开场概览', startSec: 0, endSec: 6 },
      { id: 'ch-2', title: '模块化流水线', startSec: 6, endSec: 12 },
    ],
    scenes: [
      {
        id: 'scene-1',
        type: 'title-card',
        label: '开场主标题',
        startSec: 0,
        endSec: 6,
        transition: 'fade',
        props: {
          eyebrow: 'COODANCE STUDIO v2',
          heading: title,
          subheading: '卡片式模块化 DAG 流水线 · 多流水线并行视频引擎',
          badge: '1920×1080 · 60fps',
        },
      },
      {
        id: 'scene-2',
        type: 'data-ui',
        label: '模块化流水线总览',
        startSec: 6,
        endSec: 12,
        transition: 'slide-left',
        props: {
          variant: 'pipeline',
          heading: '四大能力模块 · 类 Dify 流水线编排',
          subheading: '文案生成 · 语音输出 · AI 素材工坊 · Remotion 精剪渲染',
          pipelineSteps: [
            { title: '1. 文案与语音模块', subtitle: 'AI 写稿 / 脚本解析 + SHA-256 增量配音与气口裁切', status: 'done' },
            { title: '2. AI 素材与工坊模块', subtitle: 'Iterator 逐镜生图/生视频 + FFprobe 抽帧 + Logo/Lottie/SFX', status: 'active' },
            { title: '3. 精剪工作台与 60fps 渲染', subtitle: '人工审校断点 + 5 轨同步时间轴 + H.264 导出', status: 'queued' },
          ],
        },
      },
    ],
    overlays: [],
    sfxEvents: [],
  };
}

export function loadProjectManifest(paths: ProjectPaths): ProjectManifest {
  if (!fs.existsSync(paths.projectFile)) {
    throw new Error(`Project manifest not found at ${paths.projectFile}`);
  }
  return JSON.parse(fs.readFileSync(paths.projectFile, 'utf8')) as ProjectManifest;
}

export function saveProjectManifest(paths: ProjectPaths, manifest: ProjectManifest): void {
  const next: ProjectManifest = {
    ...manifest,
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(paths.projectFile, JSON.stringify(next, null, 2), 'utf8');
}

export function getPipelineGraph(paths: ProjectPaths, pipelineId: string): PipelineGraph {
  const pPaths = resolvePipelinePaths(paths, pipelineId);
  if (!fs.existsSync(pPaths.pipelineFile)) {
    throw new Error(`Pipeline "${pipelineId}" not found in project "${paths.slug}".`);
  }
  return JSON.parse(fs.readFileSync(pPaths.pipelineFile, 'utf8')) as PipelineGraph;
}

export function savePipelineGraph(
  paths: ProjectPaths,
  pipelineId: string,
  graph: PipelineGraph,
): PipelineGraph {
  const manifest = loadProjectManifest(paths);
  const pPaths = resolvePipelinePaths(paths, pipelineId);
  ensurePipelineDirs(pPaths);

  const now = new Date().toISOString();
  const nextGraph: PipelineGraph = {
    ...graph,
    id: pPaths.pipelineId,
    updatedAt: now,
  };
  fs.writeFileSync(pPaths.pipelineFile, JSON.stringify(nextGraph, null, 2), 'utf8');

  const entry = manifest.pipelines.find((p) => p.id === pPaths.pipelineId);
  if (entry) {
    entry.name = nextGraph.name;
    entry.description = nextGraph.description;
    entry.sourceTemplateId = nextGraph.sourceTemplateId;
    entry.updatedAt = now;
  } else {
    manifest.pipelines.push({
      id: pPaths.pipelineId,
      name: nextGraph.name,
      description: nextGraph.description,
      sourceTemplateId: nextGraph.sourceTemplateId,
      createdAt: nextGraph.createdAt || now,
      updatedAt: now,
    });
  }
  saveProjectManifest(paths, manifest);

  // Ensure state has entries for newly added nodes
  const state = loadPipelineState(pPaths, nextGraph);
  savePipelineState(pPaths, state);

  return nextGraph;
}

export function getProjectAllPipelineGraphs(paths: ProjectPaths): Record<string, PipelineGraph> {
  const manifest = loadProjectManifest(paths);
  const map: Record<string, PipelineGraph> = {};
  for (const entry of manifest.pipelines) {
    try {
      map[entry.id] = getPipelineGraph(paths, entry.id);
    } catch {
      // skip missing
    }
  }
  return map;
}

export function createProjectPipeline(
  paths: ProjectPaths,
  options: CreatePipelineOptions,
): PipelineGraph {
  const manifest = loadProjectManifest(paths);
  const baseId = sanitizePipelineId(options.id?.trim() || options.name || `pipeline-${Date.now()}`);
  let finalId = baseId;
  let suffix = 2;
  while (manifest.pipelines.some((p) => p.id === finalId)) {
    finalId = `${baseId}-${suffix++}`;
  }

  const pPaths = resolvePipelinePaths(paths, finalId);
  ensurePipelineDirs(pPaths);

  let graph: PipelineGraph;
  const now = new Date().toISOString();

  if (options.dsl) {
    const doc = parseAndValidatePipelineDsl(options.dsl);
    graph = {
      ...doc.graph,
      id: finalId,
      name: options.name?.trim() || doc.meta.name || doc.graph.name,
      description: options.description ?? doc.meta.description ?? doc.graph.description,
      createdAt: now,
      updatedAt: now,
    };
  } else if (options.blank) {
    graph = buildBlankPipelineGraph(
      finalId,
      options.name?.trim() || '空白流水线',
      options.description || '',
    );
  } else {
    const templateId = options.templateId || CLASSIC_TEMPLATE_ID;
    const tpl = getTemplateById(templateId) || getTemplateById(CLASSIC_TEMPLATE_ID)!;
    graph = instantiateGraphFromTemplate(tpl, finalId, {
      name: options.name?.trim() || tpl.name,
      description: options.description ?? tpl.description,
      theme: options.theme || manifest.defaultTheme,
      topic: options.topic || manifest.title,
    });
  }

  fs.writeFileSync(pPaths.pipelineFile, JSON.stringify(graph, null, 2), 'utf8');
  savePipelineState(pPaths, createInitialPipelineState(graph));

  if (options.initialScript !== undefined) {
    fs.writeFileSync(pPaths.scriptFile, options.initialScript, 'utf8');
  } else if (!fs.existsSync(pPaths.scriptFile)) {
    fs.writeFileSync(pPaths.scriptFile, DEFAULT_SCRIPT, 'utf8');
  }

  if (!fs.existsSync(pPaths.editPlanFile)) {
    const starterPlan = buildStarterEditPlan(
      options.topic || manifest.title || graph.name,
      options.theme || manifest.defaultTheme || 'obsidian-studio',
    );
    fs.writeFileSync(pPaths.editPlanFile, JSON.stringify(starterPlan, null, 2), 'utf8');
  }

  manifest.pipelines.push({
    id: finalId,
    name: graph.name,
    description: graph.description,
    sourceTemplateId: graph.sourceTemplateId,
    createdAt: now,
    updatedAt: now,
  });
  if (!manifest.defaultPipelineId) {
    manifest.defaultPipelineId = finalId;
  }
  saveProjectManifest(paths, manifest);

  return graph;
}

export function duplicateProjectPipeline(
  paths: ProjectPaths,
  sourcePipelineId: string,
  options?: { newId?: string; newName?: string },
): PipelineGraph {
  const sourceGraph = getPipelineGraph(paths, sourcePipelineId);
  const sourcePaths = resolvePipelinePaths(paths, sourcePipelineId);
  const manifest = loadProjectManifest(paths);

  const newName = options?.newName?.trim() || `${sourceGraph.name} (副本)`;
  const baseId = sanitizePipelineId(options?.newId?.trim() || `${sourcePipelineId}-copy`);
  let finalId = baseId;
  let suffix = 2;
  while (manifest.pipelines.some((p) => p.id === finalId)) {
    finalId = `${baseId}-${suffix++}`;
  }

  const targetPaths = resolvePipelinePaths(paths, finalId);
  ensurePipelineDirs(targetPaths);

  const now = new Date().toISOString();
  const clonedGraph: PipelineGraph = {
    ...JSON.parse(JSON.stringify(sourceGraph)),
    id: finalId,
    name: newName,
    createdAt: now,
    updatedAt: now,
  };
  fs.writeFileSync(targetPaths.pipelineFile, JSON.stringify(clonedGraph, null, 2), 'utf8');
  savePipelineState(targetPaths, createInitialPipelineState(clonedGraph));

  if (fs.existsSync(sourcePaths.scriptFile)) {
    fs.copyFileSync(sourcePaths.scriptFile, targetPaths.scriptFile);
  }
  if (fs.existsSync(sourcePaths.editPlanFile)) {
    fs.copyFileSync(sourcePaths.editPlanFile, targetPaths.editPlanFile);
  }

  manifest.pipelines.push({
    id: finalId,
    name: clonedGraph.name,
    description: clonedGraph.description,
    sourceTemplateId: clonedGraph.sourceTemplateId,
    createdAt: now,
    updatedAt: now,
  });
  saveProjectManifest(paths, manifest);

  return clonedGraph;
}

export function deleteProjectPipeline(paths: ProjectPaths, pipelineId: string): ProjectManifest {
  const manifest = loadProjectManifest(paths);
  const safeId = sanitizePipelineId(pipelineId);
  if (!manifest.pipelines.some((p) => p.id === safeId)) {
    throw new Error(`Pipeline "${pipelineId}" not found in project "${paths.slug}".`);
  }
  if (manifest.pipelines.length <= 1) {
    throw new Error('每个工程至少需要保留一条流水线，无法删除最后一条流水线。');
  }
  const pPaths = resolvePipelinePaths(paths, safeId);
  if (fs.existsSync(pPaths.root)) {
    fs.rmSync(pPaths.root, { recursive: true, force: true });
  }
  manifest.pipelines = manifest.pipelines.filter((p) => p.id !== safeId);
  if (manifest.defaultPipelineId === safeId) {
    manifest.defaultPipelineId = manifest.pipelines[0].id;
  }
  saveProjectManifest(paths, manifest);
  return manifest;
}

export function getPipelineSummary(paths: ProjectPaths, pipelineId: string): PipelineSummary {
  const graph = getPipelineGraph(paths, pipelineId);
  const pPaths = resolvePipelinePaths(paths, pipelineId);
  const state = loadPipelineState(pPaths, graph);

  let sceneCount = 0;
  let durationSec = 0;
  if (fs.existsSync(pPaths.editPlanFile)) {
    try {
      const plan = JSON.parse(fs.readFileSync(pPaths.editPlanFile, 'utf8')) as EditPlan;
      sceneCount = Array.isArray(plan.scenes) ? plan.scenes.length : 0;
      if (plan.scenes?.length) {
        durationSec = Math.max(...plan.scenes.map((sc) => sc.endSec || 0));
      }
    } catch {
      // ignore
    }
  }
  if (fs.existsSync(pPaths.audioTimelineFile)) {
    try {
      const tl = JSON.parse(fs.readFileSync(pPaths.audioTimelineFile, 'utf8')) as AudioTimeline;
      if (tl.totalDurationSec > 0) durationSec = Math.max(durationSec, tl.totalDurationSec);
    } catch {
      // ignore
    }
  }

  const outMp4s = fs.existsSync(pPaths.outDir)
    ? fs
        .readdirSync(pPaths.outDir)
        .filter((f) => f.endsWith('.mp4'))
        .sort((a, b) => {
          const sa = fs.statSync(path.join(pPaths.outDir, a)).mtimeMs;
          const sb = fs.statSync(path.join(pPaths.outDir, b)).mtimeMs;
          return sb - sa;
        })
    : [];

  return {
    id: graph.id,
    name: graph.name,
    description: graph.description,
    sourceTemplateId: graph.sourceTemplateId,
    nodeCount: graph.nodes.length,
    edgeCount: graph.edges.length,
    status: state.status,
    activeRunId: state.activeRunId,
    pausedNodeId: state.pausedNodeId,
    updatedAt: graph.updatedAt,
    hasScript: fs.existsSync(pPaths.scriptFile),
    hasVoiceover: fs.existsSync(pPaths.voiceoverFile),
    hasTimeline: fs.existsSync(pPaths.audioTimelineFile),
    hasEditPlan: fs.existsSync(pPaths.editPlanFile),
    hasRenderedVideo: outMp4s.length > 0,
    durationSec: Number(durationSec.toFixed(2)),
    sceneCount,
    latestRenderFile: outMp4s[0]
      ? toPosixPath(path.relative(paths.root, path.join(pPaths.outDir, outMp4s[0])))
      : undefined,
  };
}

export function getPipelineWorkspaceData(paths: ProjectPaths, pipelineId: string) {
  const graph = getPipelineGraph(paths, pipelineId);
  const pPaths = resolvePipelinePaths(paths, pipelineId);
  const state = loadPipelineState(pPaths, graph);
  const runs = listPipelineRunRecords(pPaths, 20);
  const summary = getPipelineSummary(paths, pipelineId);

  const script = fs.existsSync(pPaths.scriptFile) ? fs.readFileSync(pPaths.scriptFile, 'utf8') : '';
  let editPlan: EditPlan | null = null;
  let editPlanRaw = '';
  if (fs.existsSync(pPaths.editPlanFile)) {
    editPlanRaw = fs.readFileSync(pPaths.editPlanFile, 'utf8');
    try {
      editPlan = JSON.parse(editPlanRaw) as EditPlan;
    } catch {
      editPlan = null;
    }
  }

  let timeline: AudioTimeline | null = null;
  if (fs.existsSync(pPaths.audioTimelineFile)) {
    try {
      timeline = JSON.parse(fs.readFileSync(pPaths.audioTimelineFile, 'utf8')) as AudioTimeline;
    } catch {
      timeline = null;
    }
  }

  const subtitlesSrt = fs.existsSync(pPaths.subtitlesFile)
    ? fs.readFileSync(pPaths.subtitlesFile, 'utf8')
    : '';

  const renders = fs.existsSync(pPaths.outDir)
    ? fs
        .readdirSync(pPaths.outDir)
        .filter((f) => f.endsWith('.mp4'))
        .map((f) => {
          const full = path.join(pPaths.outDir, f);
          const stat = fs.statSync(full);
          return {
            name: f,
            relativePath: toPosixPath(path.relative(paths.root, full)),
            sizeBytes: stat.size,
            modifiedAt: stat.mtime.toISOString(),
          };
        })
        .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt))
    : [];

  return {
    summary,
    graph,
    state,
    runs,
    script,
    editPlan,
    editPlanRaw,
    timeline,
    subtitlesSrt,
    renders,
  };
}

export async function initProject(
  workspaceDir: string,
  slug: string,
  options: InitProjectOptions = {},
): Promise<ProjectPaths> {
  fs.mkdirSync(workspaceDir, { recursive: true });
  const paths = resolveProjectPaths(workspaceDir, slug);

  if (isLegacyFlatProject(paths)) {
    await ensureProjectMigrated(paths);
    return paths;
  }

  ensureProjectDirs(paths);

  const title = options.title?.trim() || paths.slug;
  const theme = options.theme ?? 'obsidian-studio';
  const now = new Date().toISOString();
  const initialPipelineId = sanitizePipelineId(options.pipelineId || 'default');

  if (!fs.existsSync(paths.projectFile)) {
    const manifest: ProjectManifest = {
      schemaVersion: 2,
      slug: paths.slug,
      title,
      description: options.description?.trim() || '',
      defaultTheme: theme,
      defaultPipelineId: initialPipelineId,
      createdAt: now,
      updatedAt: now,
      pipelines: [],
    };
    fs.writeFileSync(paths.projectFile, JSON.stringify(manifest, null, 2), 'utf8');

    createProjectPipeline(paths, {
      id: initialPipelineId,
      name: options.pipelineName?.trim() || '主视频流水线',
      templateId: options.templateId === 'blank' ? undefined : options.templateId || CLASSIC_TEMPLATE_ID,
      blank: options.templateId === 'blank',
      theme,
      topic: title,
      initialScript: options.scriptContent ?? DEFAULT_SCRIPT,
    });
  }

  await ensureProjectGitRepo(paths);
  const snaps = await listProjectSnapshots(paths);
  if (snaps.length === 0) {
    await createProjectSnapshot(paths, 'Initial v2 multi-pipeline project scaffold');
  }

  return paths;
}

export async function seedDemoProject(
  workspaceDir: string,
  slug = 'demo-coodance-launch',
  ffmpegCustom?: { ffmpegPath?: string; ffprobePath?: string },
  options?: SeedDemoOptions,
): Promise<ProjectPaths> {
  const paths = await initProject(workspaceDir, slug, {
    title: 'CooDance v2 · 官方 10 镜深度宣传片',
    theme: 'obsidian-studio',
    templateId: CLASSIC_TEMPLATE_ID,
    pipelineId: 'default',
    pipelineName: '10 镜官方宣传主流程',
    scriptContent: PROMO_DEMO_SCRIPT,
  });

  const { pipelinePaths, scopedPaths } = scopePathsToPipeline(paths, 'default');
  ensurePipelineDirs(pipelinePaths);

  const existingScript = fs.existsSync(pipelinePaths.scriptFile)
    ? fs.readFileSync(pipelinePaths.scriptFile, 'utf8')
    : '';
  if (existingScript.trim() !== PROMO_DEMO_SCRIPT.trim()) {
    await createProjectSnapshot(paths, 'Auto-backup before refreshing 10-scene promo demo').catch(() => {});
    fs.writeFileSync(pipelinePaths.scriptFile, PROMO_DEMO_SCRIPT, 'utf8');
  }

  const bundledMedia = copyBundledDemoMedia(paths, options?.demoAssetsDir);
  const demoVideoPath = path.join(paths.assetsDir, 'studio_demo_clip.mp4');
  if (!bundledMedia.studioVideo && !fs.existsSync(demoVideoPath)) {
    try {
      await runFfmpeg(
        [
          '-y',
          '-f',
          'lavfi',
          '-i',
          'color=c=#0c0c0e:s=1280x720:r=30:d=16',
          '-vf',
          'drawbox=x=40:y=40:w=1200:h=640:color=#18181c@0.95:t=fill,drawbox=x=80:y=96:w=740:h=416:color=#d99b26@0.35:t=4,drawbox=x=80:y=544:w=1120:h=100:color=#4cb487@0.25:t=fill',
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          '-movflags',
          '+faststart',
          demoVideoPath,
        ],
        ffmpegCustom,
      );
      bundledMedia.studioVideo = 'assets/studio_demo_clip.mp4';
    } catch {
      // ignore if lavfi unavailable
    }
  }

  const logoReact = await fetchAndSaveLogo(paths, 'react', 'react').catch(() => null);
  const logoNode = await fetchAndSaveLogo(paths, 'nodedotjs', 'nodejs').catch(() => null);
  const lottiePulse = await fetchAndSaveLottie(paths, 'pulse-ring', 'pulse-ring').catch(() => null);
  const lottieCheck = await fetchAndSaveLottie(paths, 'check-badge', 'check-badge').catch(() => null);
  const lottieAudioBars = await fetchAndSaveLottie(paths, 'audio-bars', 'audio-bars').catch(() => null);
  generateProjectSfx(paths, [
    'impact',
    'whoosh',
    'swoosh',
    'pop',
    'chime',
    'notification',
    'typing',
    'success',
  ]);

  let timeline: AudioTimeline | null = null;
  const reqTts = options?.tts;
  const hasDoubaoCreds = Boolean(
    (reqTts?.doubaoAppId || process.env.VOLC_TTS_APP_ID) &&
      (reqTts?.doubaoAccessToken || process.env.VOLC_TTS_ACCESS_TOKEN),
  );
  const shouldAttemptLiveTts =
    Boolean(reqTts?.provider) && (reqTts!.provider !== 'doubao' || hasDoubaoCreds);

  if (shouldAttemptLiveTts && reqTts) {
    try {
      const liveTimeline = await runTtsPipeline(
        scopedPaths,
        {
          provider: reqTts.provider,
          voice:
            reqTts.voice ||
            (reqTts.provider === 'doubao'
              ? DEMO_DEFAULT_VOICE
              : reqTts.provider === 'edge'
                ? 'zh-CN-YunxiNeural'
                : 'studio-warm-zh'),
          speed: reqTts.speed ?? DEMO_DEFAULT_SPEED,
          silenceThresholdDb: reqTts.silenceThresholdDb ?? -38,
          maxInternalPauseMs: reqTts.maxInternalPauseMs ?? 240,
          paragraphPauseMs: reqTts.paragraphPauseMs ?? 560,
          sentencePauseMs: reqTts.sentencePauseMs ?? 220,
          forceRegenerate: reqTts.forceRegenerate,
          doubaoAppId: reqTts.doubaoAppId,
          doubaoAccessToken: reqTts.doubaoAccessToken,
          doubaoResourceId: reqTts.doubaoResourceId,
          doubaoEndpoint: reqTts.doubaoEndpoint,
        },
        ffmpegCustom,
        options?.onProgress,
      );
      if (reqTts.provider !== 'local' && liveTimeline.provider === 'local') {
        timeline = copyBundledDemoAudio(scopedPaths, options?.demoAssetsDir) || liveTimeline;
      } else {
        timeline = liveTimeline;
      }
    } catch {
      timeline = copyBundledDemoAudio(scopedPaths, options?.demoAssetsDir);
    }
  } else {
    timeline = copyBundledDemoAudio(scopedPaths, options?.demoAssetsDir);
  }

  if (!timeline) {
    timeline = await runTtsPipeline(
      scopedPaths,
      { provider: 'local', voice: 'studio-warm-zh', speed: DEMO_DEFAULT_SPEED },
      ffmpegCustom,
      options?.onProgress,
    );
  }

  const assetsManifest = await inspectProjectAssets(paths, { thumbsPerVideo: 6 }, ffmpegCustom);

  const plan = buildPromoDemoEditPlan(timeline, {
    ...bundledMedia,
    logoReact: logoReact?.relativePath,
    logoNode: logoNode?.relativePath,
    lottiePulse: lottiePulse?.relativePath,
    lottieCheck: lottieCheck?.relativePath,
    lottieAudioBars: lottieAudioBars?.relativePath,
  });

  fs.writeFileSync(pipelinePaths.editPlanFile, JSON.stringify(plan, null, 2), 'utf8');

  // Seed pipeline state so every prepared card shows ready/cached status immediately
  const graph = getPipelineGraph(paths, 'default');
  const state = createInitialPipelineState(graph);
  const now = new Date().toISOString();
  state.nodeStates.start = { nodeId: 'start', status: 'succeeded', completedAt: now, message: '10 镜宣传片参数就绪' };
  state.nodeStates.script_editor = {
    nodeId: 'script_editor',
    status: 'succeeded',
    completedAt: now,
    message: `${timeline.sentences.length} 句宣传片脚本就绪`,
    outputs: { script: PROMO_DEMO_SCRIPT, sentenceCount: timeline.sentences.length },
  };
  state.nodeStates.voice_tts = {
    nodeId: 'voice_tts',
    status: 'succeeded',
    completedAt: now,
    message: `${timeline.totalDurationSec.toFixed(1)}s · 豆包 2.0 音频就绪`,
    outputs: { timeline, voiceoverFile: timeline.voiceoverFile, durationSec: timeline.totalDurationSec },
  };
  state.nodeStates.asset_inspect = {
    nodeId: 'asset_inspect',
    status: 'succeeded',
    completedAt: now,
    message: `共 ${assetsManifest.assets.length} 个素材已探测抽帧`,
    outputs: { manifest: assetsManifest, count: assetsManifest.assets.length },
  };
  state.nodeStates.asset_workshop = {
    nodeId: 'asset_workshop',
    status: 'succeeded',
    completedAt: now,
    message: 'Logo / Lottie / 8 款 DSP 音效已就绪',
  };
  state.nodeStates.storyboard_plan = {
    nodeId: 'storyboard_plan',
    status: 'succeeded',
    completedAt: now,
    message: `${plan.scenes.length} 镜全对齐分镜就绪`,
    outputs: { editPlan: plan, sceneCount: plan.scenes.length },
  };
  state.nodeStates.storyboard_edit = {
    nodeId: 'storyboard_edit',
    status: 'succeeded',
    completedAt: now,
    message: '已校验通过，可展开 5 轨工作台预览或直接渲染',
    outputs: { editPlan: plan, sceneCount: plan.scenes.length },
  };
  savePipelineState(pipelinePaths, state);

  await createProjectSnapshot(paths, 'Seeded CooDance v2 10-scene official promo demo');
  return paths;
}

export async function getProjectSummary(
  workspaceDir: string,
  slug: string,
): Promise<ProjectSummary> {
  const paths = resolveProjectPaths(workspaceDir, slug);
  const manifest = await ensureProjectMigrated(paths);
  const stat = fs.statSync(paths.root);

  const pipelines: PipelineSummary[] = [];
  for (const entry of manifest.pipelines) {
    try {
      pipelines.push(getPipelineSummary(paths, entry.id));
    } catch {
      // skip missing
    }
  }

  const primary =
    pipelines.find((p) => p.id === manifest.defaultPipelineId) || pipelines[0];

  let assetCount = 0;
  if (fs.existsSync(paths.assetsManifestFile)) {
    try {
      const m = JSON.parse(fs.readFileSync(paths.assetsManifestFile, 'utf8')) as AssetsManifest;
      assetCount = m.assets?.length || 0;
    } catch {
      // ignore
    }
  }

  const snapshots = await listProjectSnapshots(paths);

  return {
    slug: paths.slug,
    title: manifest.title || paths.slug,
    description: manifest.description,
    path: paths.root,
    updatedAt: manifest.updatedAt || stat.mtime.toISOString(),
    schemaVersion: 2,
    defaultPipelineId: manifest.defaultPipelineId || primary?.id || 'default',
    pipelineCount: pipelines.length,
    pipelines,
    hasScript: Boolean(primary?.hasScript),
    hasVoiceover: Boolean(primary?.hasVoiceover),
    hasTimeline: Boolean(primary?.hasTimeline),
    hasAssetsManifest: fs.existsSync(paths.assetsManifestFile),
    hasEditPlan: Boolean(primary?.hasEditPlan),
    hasRenderedVideo: pipelines.some((p) => p.hasRenderedVideo),
    durationSec: primary?.durationSec || 0,
    sceneCount: primary?.sceneCount || 0,
    assetCount,
    snapshotCount: snapshots.length,
    latestRenderFile: primary?.latestRenderFile || pipelines.find((p) => p.latestRenderFile)?.latestRenderFile,
  };
}

export async function listProjects(workspaceDir: string): Promise<ProjectSummary[]> {
  if (!fs.existsSync(workspaceDir)) {
    fs.mkdirSync(workspaceDir, { recursive: true });
    return [];
  }

  const entries = fs.readdirSync(workspaceDir, { withFileTypes: true });
  const summaries: ProjectSummary[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const candidateRoot = path.join(workspaceDir, entry.name);
    const looksLikeProject =
      fs.existsSync(path.join(candidateRoot, 'project.json')) ||
      fs.existsSync(path.join(candidateRoot, 'script.txt')) ||
      fs.existsSync(path.join(candidateRoot, 'edit_plan.json'));
    if (!looksLikeProject) continue;

    try {
      summaries.push(await getProjectSummary(workspaceDir, entry.name));
    } catch {
      // skip invalid directory names
    }
  }

  return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
