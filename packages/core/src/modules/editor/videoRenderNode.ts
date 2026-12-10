import { AudioTimeline } from '../../types/index.js';
import { renderProjectVideo } from './render.js';
import { validateEditPlan } from './editPlanValidator.js';
import { NodeModuleDefinition } from '../contract.js';
import fs from 'node:fs';
import path from 'node:path';

function materializeIncomingTimeline(
  audioTimelineFile: string,
  incoming: unknown,
): void {
  const timeline = incoming as Partial<AudioTimeline> | undefined;
  if (
    !timeline ||
    typeof timeline !== 'object' ||
    !Array.isArray(timeline.sentences) ||
    typeof timeline.totalDurationSec !== 'number'
  ) {
    return;
  }
  const exists = fs.existsSync(audioTimelineFile);
  if (exists) {
    let existingValid = false;
    let existingGeneratedAt: string | undefined;
    try {
      const parsed = JSON.parse(fs.readFileSync(audioTimelineFile, 'utf8')) as {
        generatedAt?: string;
        sentences?: unknown;
      };
      existingValid = Boolean(parsed && typeof parsed === 'object' && Array.isArray(parsed.sentences));
      existingGeneratedAt = parsed?.generatedAt;
    } catch {
      existingValid = false;
    }
    if (existingValid) {
      const incomingTs = timeline.generatedAt ? Date.parse(timeline.generatedAt) : Number.NaN;
      const existingTs = existingGeneratedAt ? Date.parse(existingGeneratedAt) : Number.NaN;
      if (!Number.isFinite(incomingTs) || (Number.isFinite(existingTs) && incomingTs <= existingTs)) {
        return;
      }
    }
  }
  fs.mkdirSync(path.dirname(audioTimelineFile), { recursive: true });
  fs.writeFileSync(audioTimelineFile, JSON.stringify(timeline, null, 2), 'utf8');
}

let activeRenders = 0;
const renderWaiters: Array<() => void> = [];

async function acquireRenderSlot(maxConcurrent: number, abortSignal: AbortSignal): Promise<void> {
  if (abortSignal.aborted) throw new Error('Pipeline run cancelled');
  const limit = Math.max(1, maxConcurrent || 2);
  if (activeRenders < limit) {
    activeRenders++;
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      const idx = renderWaiters.indexOf(wake);
      if (idx >= 0) renderWaiters.splice(idx, 1);
      reject(new Error('Pipeline run cancelled while waiting for render slot'));
    };
    const wake = () => {
      abortSignal.removeEventListener('abort', onAbort);
      activeRenders++;
      resolve();
    };
    abortSignal.addEventListener('abort', onAbort, { once: true });
    renderWaiters.push(wake);
  });
}

function releaseRenderSlot(): void {
  activeRenders = Math.max(0, activeRenders - 1);
  const next = renderWaiters.shift();
  if (next) next();
}

export const videoRenderNodeModule: NodeModuleDefinition = {
  meta: {
    type: 'editor.video-render',
    category: 'editor',
    title: 'Remotion 视频渲染导出',
    titleEn: 'Remotion Video Render',
    description:
      '基于校验通过的 edit_plan.json 与配音时间轴，启动无头 Chromium + Remotion 渲染 H.264 MP4 成片至当前流水线 out/ 目录（支持渲染前自动快照与并发限流）。',
    descriptionEn:
      'Renders final H.264 MP4 video via Remotion headless Chromium into the pipeline out/ directory with concurrency limiting and auto-snapshot.',
    icon: 'Clapperboard',
    accentColor: '#ef4444',
    workbench: 'render',
    inputs: [
      { key: 'editPlan', label: '分镜方案', labelEn: 'Edit Plan', type: 'edit_plan' },
      { key: 'timeline', label: '配音时间轴', labelEn: 'Audio Timeline', type: 'audio_timeline' },
    ],
    outputs: [
      { key: 'video', label: '渲染结果对象', labelEn: 'Render Result', type: 'video_output' },
      { key: 'relativePath', label: '成片相对路径', labelEn: 'Video Path', type: 'string' },
      { key: 'durationSec', label: '成片时长 (秒)', labelEn: 'Duration (sec)', type: 'number' },
      { key: 'sizeBytes', label: '文件体积 (字节)', labelEn: 'File Size', type: 'number' },
    ],
    configFields: [
      {
        key: 'preset',
        label: '渲染预设',
        labelEn: 'Render Preset',
        type: 'select',
        defaultValue: 'production',
        options: [
          { value: 'production', label: '成品交付 (1080p · 60fps · CRF 18)' },
          { value: 'draft', label: '快速草稿 (720p · 30fps · CRF 24)' },
        ],
      },
      {
        key: 'outputName',
        label: '输出文件名（留空自动按流水线名生成）',
        labelEn: 'Output Filename',
        type: 'text',
        defaultValue: '',
        placeholder: '例如 promo-v1.mp4',
      },
      {
        key: 'crf',
        label: 'H.264 画质 CRF（数值越小画质越高）',
        labelEn: 'H.264 CRF Quality',
        type: 'number',
        defaultValue: 18,
        min: 12,
        max: 32,
        step: 1,
      },
      {
        key: 'autoSnapshot',
        label: '渲染导出前自动打工程 Git 快照',
        labelEn: 'Auto Git Snapshot Before Render',
        type: 'boolean',
        defaultValue: true,
      },
    ],
    defaultConfig: {
      preset: 'production',
      outputName: '',
      crf: 18,
      autoSnapshot: true,
    },
  },
  async execute(ctx) {
    const cfg = ctx.node.config || {};
    const preset = cfg.preset === 'draft' ? 'draft' : 'production';
    const defaultCrf = preset === 'draft' ? 24 : 18;
    const rawCrf =
      cfg.crf === undefined ||
      cfg.crf === null ||
      typeof cfg.crf === 'boolean' ||
      (typeof cfg.crf === 'string' && cfg.crf.trim() === '')
        ? defaultCrf
        : Number(cfg.crf);
    const crf = Number.isFinite(rawCrf) ? Math.max(12, Math.min(32, Math.round(rawCrf))) : defaultCrf;
    const outputName =
      typeof cfg.outputName === 'string' && cfg.outputName.trim()
        ? ctx.interpolateText(cfg.outputName.trim())
        : `${ctx.projectSlug}-${ctx.pipelineId}-${preset}.mp4`;

    // Materialize incoming AudioTimeline (e.g. from cross-pipeline reference) if local audio_timeline.json is missing or older
    materializeIncomingTimeline(ctx.pipelinePaths.audioTimelineFile, ctx.inputs.timeline);

    const hasExternalEditPlanBinding =
      typeof ctx.node.inputs?.editPlan === 'string' &&
      /\{\{\s*pipeline\./.test(ctx.node.inputs.editPlan);
    const hasIncomingPlan = Boolean(ctx.inputs.editPlan && typeof ctx.inputs.editPlan === 'object');
    const localPlanExists = fs.existsSync(ctx.pipelinePaths.editPlanFile);

    let planJson: unknown;
    let shouldPersistPlan = false;
    if (hasIncomingPlan && (!localPlanExists || hasExternalEditPlanBinding)) {
      planJson = ctx.inputs.editPlan;
      shouldPersistPlan = true;
    } else if (localPlanExists) {
      try {
        planJson = JSON.parse(fs.readFileSync(ctx.pipelinePaths.editPlanFile, 'utf8'));
      } catch (err) {
        throw new Error(
          `渲染前 edit_plan.json 解析失败（JSON 语法错误）：${err instanceof Error ? err.message : String(err)}`,
        );
      }
    } else {
      throw new Error('渲染前缺少 edit_plan.json，请先执行上游分镜编排或精剪节点。');
    }

    const validation = validateEditPlan(ctx.scopedPaths, planJson);
    if (!validation.valid) {
      throw new Error(
        `渲染门禁阻断：分镜存在 ${validation.errors.length} 项错误（首项：[${validation.errors[0]?.path}] ${validation.errors[0]?.message}）`,
      );
    }

    if (shouldPersistPlan) {
      fs.mkdirSync(path.dirname(ctx.pipelinePaths.editPlanFile), { recursive: true });
      fs.writeFileSync(
        ctx.pipelinePaths.editPlanFile,
        JSON.stringify(validation.normalizedPlan || planJson, null, 2),
        'utf8',
      );
    }

    ctx.emitProgress(0.02, '正在申请 Remotion 渲染资源槽位...', 'queued', 'info');
    await acquireRenderSlot(ctx.settings.pipeline.maxConcurrentRenders, ctx.abortSignal);
    try {
      const result = await renderProjectVideo(
        ctx.scopedPaths,
        {
          preset,
          crf,
          outputName,
          autoSnapshot: cfg.autoSnapshot !== false,
        },
        (stage, progress, message) => {
          ctx.emitProgress(progress, message, stage, stage === 'done' ? 'success' : 'info');
        },
        ctx.abortSignal,
      );

      return {
        outputs: {
          video: result,
          outputPath: result.outputPath,
          relativePath: result.relativePath,
          durationSec: result.durationSec,
          sizeBytes: result.sizeBytes,
          snapshotTag: result.snapshotTag,
        },
        summary: `${result.width}×${result.height}@${result.fps} · ${(result.sizeBytes / 1024 / 1024).toFixed(2)} MB`,
      };
    } finally {
      releaseRenderSlot();
    }
  },
};
