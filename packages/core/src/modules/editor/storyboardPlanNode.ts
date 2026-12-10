import fs from 'node:fs';
import path from 'node:path';
import { AudioTimeline, EditPlan, VideoThemeId } from '../../types/index.js';
import { createProjectSnapshot } from '../../infra/snapshot.js';
import { resolveLlmProfile } from '../../infra/settings.js';
import { generateAiEditPlan } from './aiStoryboard.js';
import { validateEditPlan } from './editPlanValidator.js';
import { inspectProjectAssets } from '../media/inspectAssets.js';
import { NodeModuleDefinition } from '../contract.js';

function dimensionsForAspect(aspectRatio: string): { width: number; height: number } {
  if (aspectRatio === '9:16') return { width: 1080, height: 1920 };
  if (aspectRatio === '1:1') return { width: 1080, height: 1080 };
  return { width: 1920, height: 1080 };
}

export const storyboardPlanNodeModule: NodeModuleDefinition = {
  meta: {
    type: 'editor.storyboard-plan',
    category: 'editor',
    title: 'AI / 智能分镜编排',
    titleEn: 'AI / Smart Storyboard Planner',
    description:
      '融合配音时间轴（audio_timeline.json）与工程共享素材清单（含录屏、AI 生图/生视频、Logo、Lottie、SFX），通过 LLM 或确定性对齐引擎自动生成无断层 edit_plan.json。',
    descriptionEn:
      'Aligns audio timeline and shared assets into a gapless declarative edit_plan.json via LLM or deterministic engine.',
    icon: 'LayoutDashboard',
    accentColor: '#f43f5e',
    workbench: 'storyboard',
    inputs: [
      { key: 'timeline', label: '配音时间轴', labelEn: 'Audio Timeline', type: 'audio_timeline' },
      { key: 'assets', label: '素材清单', labelEn: 'Assets Manifest', type: 'asset_list' },
      { key: 'extraAssets', label: 'AI 生成素材集合', labelEn: 'AI Generated Assets', type: 'asset_list' },
    ],
    outputs: [
      { key: 'editPlan', label: '分镜方案', labelEn: 'Edit Plan', type: 'edit_plan' },
      { key: 'sceneCount', label: '分镜数量', labelEn: 'Scene Count', type: 'number' },
      { key: 'durationSec', label: '总时长 (秒)', labelEn: 'Duration (sec)', type: 'number' },
      { key: 'mode', label: '编排模式', labelEn: 'Planner Mode', type: 'string' },
    ],
    configFields: [
      {
        key: 'mode',
        label: '编排引擎模式',
        labelEn: 'Planner Mode',
        type: 'select',
        defaultValue: 'auto',
        options: [
          { value: 'auto', label: '自动（已配 API Key 用 LLM，否则确定性对齐）' },
          { value: 'llm', label: '强制使用 LLM 智能编排' },
          { value: 'deterministic', label: '纯确定性时间轴对齐（免 API 费用）' },
        ],
      },
      {
        key: 'theme',
        label: '视频视觉主题',
        labelEn: 'Video Theme',
        type: 'select',
        defaultValue: 'obsidian-studio',
        options: [
          { value: 'obsidian-studio', label: '暗影工坊 (Obsidian Studio)' },
          { value: 'ivory-editorial', label: '极简白昼 (Ivory Editorial)' },
          { value: 'cyber-emerald', label: '赛博翠光 (Cyber Emerald)' },
        ],
      },
      {
        key: 'aspectRatio',
        label: '目标画幅',
        labelEn: 'Aspect Ratio',
        type: 'select',
        defaultValue: '16:9',
        options: [
          { value: '16:9', label: '16:9 横屏 (1920×1080)' },
          { value: '9:16', label: '9:16 竖屏 (1080×1920)' },
          { value: '1:1', label: '1:1 方形 (1080×1080)' },
        ],
      },
      {
        key: 'instruction',
        label: '编导补充指令（支持 {{变量}}）',
        labelEn: 'Director Instruction',
        type: 'textarea',
        defaultValue: '',
        placeholder: '例如：优先使用 assets/ai-images/ 下生成的配图，结尾加入对比分屏...',
        supportsVariables: true,
      },
      {
        key: 'overwriteExisting',
        label: '覆盖已有 edit_plan.json（关闭时若已有手工分镜则直接复用）',
        labelEn: 'Overwrite Existing Edit Plan',
        type: 'boolean',
        defaultValue: true,
      },
      {
        key: 'profileId',
        label: 'LLM 配置 Profile ID',
        labelEn: 'LLM Profile ID',
        type: 'text',
        defaultValue: 'default',
      },
    ],
    defaultConfig: {
      mode: 'auto',
      theme: 'obsidian-studio',
      aspectRatio: '16:9',
      instruction: '',
      overwriteExisting: true,
      profileId: 'default',
    },
  },
  async execute(ctx) {
    const cfg = ctx.node.config || {};
    const overwriteExisting = cfg.overwriteExisting !== false;

    fs.mkdirSync(path.dirname(ctx.pipelinePaths.editPlanFile), { recursive: true });

    // Materialize incoming AudioTimeline (e.g. from cross-pipeline reference) if local audio_timeline.json is missing, invalid, or outdated
    const incomingTimeline = ctx.inputs.timeline as Partial<AudioTimeline> | undefined;
    if (
      incomingTimeline &&
      typeof incomingTimeline === 'object' &&
      Array.isArray(incomingTimeline.sentences) &&
      typeof incomingTimeline.totalDurationSec === 'number'
    ) {
      const exists = fs.existsSync(ctx.pipelinePaths.audioTimelineFile);
      let shouldWrite = !exists;
      if (exists) {
        let existingValid = false;
        let existingGeneratedAt: string | undefined;
        try {
          const parsed = JSON.parse(fs.readFileSync(ctx.pipelinePaths.audioTimelineFile, 'utf8')) as {
            generatedAt?: string;
            sentences?: unknown;
          };
          existingValid = Boolean(parsed && typeof parsed === 'object' && Array.isArray(parsed.sentences));
          existingGeneratedAt = parsed?.generatedAt;
        } catch {
          existingValid = false;
        }
        if (!existingValid) {
          shouldWrite = true;
        } else if (incomingTimeline.generatedAt) {
          const incomingTs = Date.parse(incomingTimeline.generatedAt);
          const existingTs = existingGeneratedAt ? Date.parse(existingGeneratedAt) : Number.NaN;
          if (Number.isFinite(incomingTs) && (!Number.isFinite(existingTs) || incomingTs > existingTs)) {
            shouldWrite = true;
          }
        }
      }
      if (shouldWrite) {
        fs.mkdirSync(path.dirname(ctx.pipelinePaths.audioTimelineFile), { recursive: true });
        fs.writeFileSync(
          ctx.pipelinePaths.audioTimelineFile,
          JSON.stringify(incomingTimeline, null, 2),
          'utf8',
        );
      }
    }

    if (!overwriteExisting && fs.existsSync(ctx.pipelinePaths.editPlanFile)) {
      try {
        const existing = JSON.parse(
          fs.readFileSync(ctx.pipelinePaths.editPlanFile, 'utf8'),
        ) as EditPlan;
        if (existing && Array.isArray(existing.scenes) && existing.scenes.length > 0) {
          const check = validateEditPlan(ctx.scopedPaths, existing);
          if (check.valid) {
            const dur = existing.scenes.reduce((m, s) => Math.max(m, s.endSec || 0), 0);
            ctx.emitProgress(
              1,
              `保留已有已对齐分镜方案（共 ${existing.scenes.length} 镜，${dur.toFixed(1)}s）`,
              'storyboard',
              'success',
            );
            return {
              outputs: {
                editPlan: existing,
                sceneCount: existing.scenes.length,
                durationSec: Number(dur.toFixed(2)),
                mode: 'preserved',
              },
              summary: `复用已有 ${existing.scenes.length} 镜方案`,
            };
          }
          ctx.emitProgress(
            0.12,
            '检测到已有分镜方案与最新配音时间轴或素材不匹配，自动触发重新对齐编排...',
            'storyboard',
            'warn',
          );
        }
      } catch {
        // Fall through to regenerate invalid JSON
      }
    }

    // Ensure shared assets manifest is up-to-date before planning
    if (!fs.existsSync(ctx.projectPaths.assetsManifestFile)) {
      await inspectProjectAssets(
        ctx.projectPaths,
        { thumbsPerVideo: 6 },
        ctx.settings.ffmpeg,
        undefined,
        ctx.abortSignal,
      );
    }

    if (fs.existsSync(ctx.pipelinePaths.editPlanFile)) {
      await createProjectSnapshot(
        ctx.projectPaths,
        `Auto-snapshot before storyboard plan (${ctx.pipelineId})`,
      ).catch(() => {});
    }

    const modePref = String(cfg.mode || 'auto');
    const profile = resolveLlmProfile(
      ctx.settings,
      typeof cfg.profileId === 'string' ? cfg.profileId : 'default',
    );
    const useApiKey = modePref === 'deterministic' ? '' : profile.apiKey;
    const theme = String(
      cfg.theme || ctx.triggerInputs.theme || ctx.settings.pipeline.defaultTheme || 'obsidian-studio',
    ) as VideoThemeId;
    const aspectRatio = String(cfg.aspectRatio || ctx.triggerInputs.aspectRatio || '16:9');
    const dims = dimensionsForAspect(aspectRatio);
    const instruction = ctx.interpolateText(String(cfg.instruction || ''));

    ctx.emitProgress(0.25, `正在编排分镜方案 (${modePref})...`, 'storyboard', 'info');

    const result = await generateAiEditPlan(ctx.scopedPaths, {
      apiKey: useApiKey,
      baseUrl: profile.baseUrl,
      model: profile.model,
      theme,
      instruction,
      abortSignal: ctx.abortSignal,
    });

    const plan: EditPlan = {
      ...result.plan,
      theme,
      videoMeta: {
        ...result.plan.videoMeta,
        width: dims.width,
        height: dims.height,
      },
    };

    // If AI images were generated in this project and scenes don't reference them yet in deterministic mode,
    // weave them naturally into image scenes so AI-Topic-to-Video templates showcase generated images!
    if (result.mode === 'deterministic' && fs.existsSync(ctx.projectPaths.aiImagesDir)) {
      const aiImgs = fs
        .readdirSync(ctx.projectPaths.aiImagesDir)
        .filter((f) => /\.(png|jpe?g|webp|svg)$/i.test(f))
        .sort()
        .map((f) => `assets/ai-images/${f}`);
      if (aiImgs.length > 0) {
        let imgCursor = 0;
        for (let i = 1; i < plan.scenes.length - 1; i++) {
          const sc = plan.scenes[i];
          if (sc.type === 'web-dom' || sc.type === 'image') {
            const chosen = aiImgs[imgCursor % aiImgs.length];
            imgCursor++;
            plan.scenes[i] = {
              ...sc,
              type: 'image',
              props: {
                assetPath: chosen,
                fit: 'cover',
                kenBurns: imgCursor % 2 === 0 ? 'zoom-in' : 'pan-right',
                showFrame: true,
                caption: sc.label,
              },
            };
          }
        }
      }
    }

    fs.writeFileSync(ctx.pipelinePaths.editPlanFile, JSON.stringify(plan, null, 2), 'utf8');
    const dur = plan.scenes.reduce((m, s) => Math.max(m, s.endSec || 0), 0);

    ctx.emitProgress(1, result.note, 'storyboard', 'success');

    return {
      outputs: {
        editPlan: plan,
        sceneCount: plan.scenes.length,
        durationSec: Number(dur.toFixed(2)),
        mode: result.mode,
      },
      summary: `${plan.scenes.length} 镜 · ${dur.toFixed(1)}s (${result.mode})`,
    };
  },
};
