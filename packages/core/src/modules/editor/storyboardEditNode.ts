import fs from 'node:fs';
import path from 'node:path';
import { AudioTimeline, EditPlan } from '../../types/index.js';
import { validateEditPlan } from './editPlanValidator.js';
import { syncProjectForRemotionStudio } from './render.js';
import { NodeModuleDefinition } from '../contract.js';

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

export const storyboardEditNodeModule: NodeModuleDefinition = {
  meta: {
    type: 'editor.storyboard-edit',
    category: 'editor',
    title: '分镜校验与精剪工作台',
    titleEn: 'Storyboard Studio & Validator',
    description:
      '对分镜方案执行 Zod Schema、时间轴连续性、素材存在性与推镜坐标强校验；支持一键展开 5 轨同步时间轴、60fps 实时画布预览与框选局部推镜精剪。',
    descriptionEn:
      'Validates edit_plan.json strictly and opens the full 5-track visual Storyboard Studio workbench with live 60fps Remotion preview.',
    icon: 'Film',
    accentColor: '#ec4899',
    workbench: 'storyboard',
    defaultReviewBreakpoint: {
      pauseBefore: false,
      pauseAfter: false,
    },
    inputs: [
      { key: 'editPlan', label: '待精剪分镜方案', labelEn: 'Edit Plan', type: 'edit_plan' },
      { key: 'timeline', label: '配音时间轴', labelEn: 'Audio Timeline', type: 'audio_timeline' },
    ],
    outputs: [
      { key: 'editPlan', label: '已定稿分镜方案', labelEn: 'Validated Edit Plan', type: 'edit_plan' },
      { key: 'validation', label: '强校验报告', labelEn: 'Validation Report', type: 'json' },
      { key: 'sceneCount', label: '分镜数', labelEn: 'Scene Count', type: 'number' },
      { key: 'durationSec', label: '总时长 (秒)', labelEn: 'Duration (sec)', type: 'number' },
    ],
    configFields: [
      {
        key: 'strictValidation',
        label: '强校验门禁（存在错误时阻断下游渲染）',
        labelEn: 'Strict Validation Gate',
        type: 'boolean',
        defaultValue: true,
      },
      {
        key: 'autoSyncRemotion',
        label: '通过后同步至 Remotion Studio 预览包',
        labelEn: 'Auto-sync to Remotion Studio',
        type: 'boolean',
        defaultValue: false,
      },
    ],
    defaultConfig: {
      strictValidation: true,
      autoSyncRemotion: false,
    },
  },
  async execute(ctx) {
    const cfg = ctx.node.config || {};
    const strictValidation = cfg.strictValidation !== false;

    fs.mkdirSync(path.dirname(ctx.pipelinePaths.editPlanFile), { recursive: true });

    // Materialize incoming AudioTimeline (e.g. from cross-pipeline reference) if local audio_timeline.json is missing or older
    materializeIncomingTimeline(ctx.pipelinePaths.audioTimelineFile, ctx.inputs.timeline);

    const hasExternalEditPlanBinding =
      typeof ctx.node.inputs?.editPlan === 'string' &&
      /\{\{\s*pipeline\./.test(ctx.node.inputs.editPlan);
    const hasIncomingPlan = Boolean(ctx.inputs.editPlan && typeof ctx.inputs.editPlan === 'object');
    const localPlanExists = fs.existsSync(ctx.pipelinePaths.editPlanFile);

    let candidate: unknown;
    let shouldPersistPlan = false;
    if (
      hasIncomingPlan &&
      (!localPlanExists || (hasExternalEditPlanBinding && !ctx.node.reviewBreakpoint?.pauseBefore))
    ) {
      candidate = ctx.inputs.editPlan;
      shouldPersistPlan = true;
    } else if (localPlanExists) {
      try {
        candidate = JSON.parse(fs.readFileSync(ctx.pipelinePaths.editPlanFile, 'utf8'));
      } catch (err) {
        throw new Error(
          `edit_plan.json 解析失败（JSON 语法错误）：${err instanceof Error ? err.message : String(err)}`,
        );
      }
    } else {
      throw new Error('缺少 edit_plan.json：请先连接上游分镜编排节点，或展开工作台创建分镜。');
    }

    ctx.emitProgress(0.35, '正在执行分镜 Schema + 时间轴 + 素材存在性强校验...', 'validate', 'info');
    const validation = validateEditPlan(ctx.scopedPaths, candidate);

    if (!validation.valid && strictValidation) {
      const topErrs = validation.errors
        .slice(0, 4)
        .map((e) => `[${e.path}] ${e.message}`)
        .join('；');
      throw new Error(`分镜强校验未通过（${validation.errors.length} 项错误）：${topErrs}`);
    }

    const plan = (validation.normalizedPlan || candidate) as EditPlan;
    if (shouldPersistPlan) {
      fs.writeFileSync(
        ctx.pipelinePaths.editPlanFile,
        JSON.stringify(plan, null, 2),
        'utf8',
      );
    }
    let syncedStudioPath: string | undefined;
    if (cfg.autoSyncRemotion) {
      try {
        const synced = syncProjectForRemotionStudio(ctx.scopedPaths);
        syncedStudioPath = synced.syncedJsonPath;
      } catch (err) {
        ctx.emitProgress(
          0.92,
          `自动同步 Remotion Studio 失败（非致命）: ${err instanceof Error ? err.message : String(err)}`,
          'sync',
          'warn',
        );
      }
    }

    ctx.emitProgress(
      1,
      validation.valid
        ? `分镜校验通过：${validation.summary.sceneCount} 镜 · ${validation.summary.planDurationSec.toFixed(1)}s（${validation.warnings.length} 条警告）`
        : `分镜存在 ${validation.errors.length} 项校验问题（非严格模式已放行）`,
      'validate',
      validation.valid ? 'success' : 'warn',
    );

    return {
      outputs: {
        editPlan: plan,
        validation,
        sceneCount: validation.summary.sceneCount,
        durationSec: validation.summary.planDurationSec,
        ...(syncedStudioPath ? { syncedStudioPath } : {}),
      },
      summary: `${validation.summary.sceneCount} 镜 · ${validation.summary.planDurationSec.toFixed(1)}s`,
    };
  },
};
