import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { VideoProviderAdapterId } from '../../types/index.js';
import { ensureProjectDirs, resolveSafeProjectFile, toPosixPath } from '../../infra/paths.js';
import { generateAiVideo } from '../../providers/video/videoProviders.js';
import { inspectProjectAssets } from './inspectAssets.js';
import { NodeModuleDefinition } from '../contract.js';

export const aiVideoGenNodeModule: NodeModuleDefinition = {
  meta: {
    type: 'media.ai-video',
    category: 'media',
    title: 'AI 生视频',
    titleEn: 'AI Video Generator',
    description:
      '通过火山方舟 Seedance 或自定义异步 REST 轮询生成视频片段（无密钥自动离线 FFmpeg 动态片段兜底），自动入库共享 assets/ai-videos/ 并抽取关键帧。',
    descriptionEn:
      'Generates video clips via Volcengine Ark Seedance or generic async REST polling (with FFmpeg motion fallback) into shared assets/ai-videos/.',
    icon: 'Clapperboard',
    accentColor: '#a855f7',
    workbench: 'assets',
    inputs: [
      { key: 'prompt', label: '视频提示词', labelEn: 'Prompt', type: 'string' },
      { key: 'referenceImage', label: '首帧参考图（可选）', labelEn: 'Reference Image', type: 'asset_ref' },
    ],
    outputs: [
      { key: 'asset', label: '生成视频素材', labelEn: 'Generated Video', type: 'asset_ref' },
      { key: 'relativePath', label: '视频相对路径', labelEn: 'Video Path', type: 'string' },
      { key: 'durationSec', label: '视频时长 (秒)', labelEn: 'Duration (sec)', type: 'number' },
    ],
    configFields: [
      {
        key: 'promptTemplate',
        label: '视频画面提示词（支持 {{变量}}）',
        labelEn: 'Video Prompt Template',
        type: 'textarea',
        defaultValue: '{{item.note}} {{item.text}}',
        supportsVariables: true,
      },
      {
        key: 'adapter',
        label: '生视频适配器',
        labelEn: 'Video Adapter',
        type: 'select',
        defaultValue: 'auto',
        options: [
          { value: 'auto', label: '跟随全局设置 (Auto)' },
          { value: 'volc-ark', label: '火山方舟豆包 Seedance' },
          { value: 'generic-async-rest', label: '通用异步 REST 轮询接口' },
          { value: 'local-fallback', label: '离线 FFmpeg 动态演示视频 (免密钥)' },
        ],
      },
      {
        key: 'aspectRatio',
        label: '视频画幅',
        labelEn: 'Aspect Ratio',
        type: 'select',
        defaultValue: '16:9',
        options: [
          { value: '16:9', label: '16:9 横屏' },
          { value: '9:16', label: '9:16 竖屏' },
          { value: '1:1', label: '1:1 方形' },
        ],
      },
      {
        key: 'durationSec',
        label: '片段时长 (秒)',
        labelEn: 'Clip Duration (sec)',
        type: 'number',
        defaultValue: 5,
        min: 2,
        max: 15,
        step: 1,
      },
      {
        key: 'model',
        label: '模型覆盖（可选）',
        labelEn: 'Model Override',
        type: 'text',
        defaultValue: '',
      },
      {
        key: 'reuseCached',
        label: '命中相同提示词缓存直接复用',
        labelEn: 'Reuse Hash Cache',
        type: 'boolean',
        defaultValue: true,
      },
    ],
    defaultConfig: {
      promptTemplate: '{{item.note}} {{item.text}}',
      adapter: 'auto',
      aspectRatio: '16:9',
      durationSec: 5,
      model: '',
      reuseCached: true,
    },
  },
  async execute(ctx) {
    if (ctx.abortSignal.aborted) {
      throw new Error('Pipeline run cancelled');
    }
    ensureProjectDirs(ctx.projectPaths);
    const cfg = ctx.node.config || {};
    const templateStr = typeof cfg.promptTemplate === 'string' ? cfg.promptTemplate : '';
    const prompt =
      (templateStr ? ctx.interpolateText(templateStr).trim() : '') ||
      (typeof ctx.inputs.prompt === 'string' ? ctx.inputs.prompt.trim() : '') ||
      String(ctx.triggerInputs.topic || 'CooDance Motion Clip');

    const aspectRatio =
      cfg.aspectRatio === '9:16' || cfg.aspectRatio === '1:1' ? cfg.aspectRatio : '16:9';
    const rawDur =
      cfg.durationSec === undefined ||
      cfg.durationSec === null ||
      typeof cfg.durationSec === 'boolean' ||
      (typeof cfg.durationSec === 'string' && cfg.durationSec.trim() === '')
        ? 5
        : Number(cfg.durationSec);
    const durationSec = Number.isFinite(rawDur) ? Math.max(2, Math.min(15, rawDur)) : 5;
    const model = typeof cfg.model === 'string' && cfg.model.trim() ? cfg.model.trim() : undefined;

    let referenceImagePath: string | undefined;
    const refInput = ctx.inputs.referenceImage;
    if (typeof refInput === 'string' && refInput.trim()) {
      referenceImagePath = resolveSafeProjectFile(ctx.projectPaths.root, refInput.trim());
    } else if (refInput && typeof refInput === 'object' && typeof (refInput as { relativePath?: string }).relativePath === 'string') {
      referenceImagePath = resolveSafeProjectFile(
        ctx.projectPaths.root,
        (refInput as { relativePath: string }).relativePath,
      );
    }

    const rawAdapter = String(cfg.adapter || 'auto');
    let adapter: VideoProviderAdapterId =
      rawAdapter === 'volc-ark' ||
      rawAdapter === 'generic-async-rest' ||
      rawAdapter === 'local-fallback'
        ? rawAdapter
        : ctx.settings.aiMedia.video.defaultAdapter || 'volc-ark';

    if (ctx.fromAgent && adapter !== 'local-fallback' && !ctx.settings.mcp.allowPaidAiMediaFromAgent) {
      ctx.emitProgress(
        0.08,
        '受 MCP 成本护栏保护（allowPaidAiMediaFromAgent=false），AI 生视频降级为本地 FFmpeg 动态演示视频。',
        'media',
        'warn',
      );
      adapter = 'local-fallback';
    }

    const hasCreds =
      adapter === 'volc-ark'
        ? Boolean(ctx.settings.aiMedia.video.volcArk.apiKey.trim())
        : adapter === 'generic-async-rest'
          ? Boolean(ctx.settings.aiMedia.video.genericRest.submitUrl.trim())
          : false;
    const lookupAdapter: VideoProviderAdapterId =
      adapter === 'local-fallback' || !hasCreds ? 'local-fallback' : adapter;

    const hashForAdapter = (adapterKey: VideoProviderAdapterId) =>
      crypto
        .createHash('sha256')
        .update(JSON.stringify({ prompt, aspectRatio, durationSec, adapter: adapterKey, model, referenceImagePath }))
        .digest('hex')
        .slice(0, 12);

    const hash = hashForAdapter(lookupAdapter);
    let outPath = path.join(ctx.projectPaths.aiVideosDir, `ai-vid-${hash}.mp4`);
    let adapterUsed: VideoProviderAdapterId = lookupAdapter;
    let isFallback = lookupAdapter === 'local-fallback';
    let actualDuration = durationSec;

    if (cfg.reuseCached !== false && fs.existsSync(outPath)) {
      ctx.emitProgress(0.8, `命中 AI 生视频缓存：${path.basename(outPath)}`, 'media', 'info');
    } else {
      const result = await generateAiVideo(
        ctx.settings,
        {
          prompt,
          referenceImagePath,
          durationSec,
          aspectRatio,
          adapter,
          model,
        },
        outPath,
        (p, msg) => ctx.emitProgress(Math.min(0.85, p), msg, 'media', 'info'),
        ctx.abortSignal,
      );
      adapterUsed = result.adapterUsed;
      isFallback = result.isFallback;
      actualDuration = result.durationSec;
      if (result.adapterUsed !== lookupAdapter) {
        const finalPath = path.join(ctx.projectPaths.aiVideosDir, `ai-vid-${hashForAdapter(result.adapterUsed)}.mp4`);
        if (finalPath !== outPath && fs.existsSync(outPath)) {
          fs.renameSync(outPath, finalPath);
          outPath = finalPath;
        }
      }
      ctx.emitProgress(0.86, result.note, 'media', result.isFallback ? 'warn' : 'info');
    }

    if (ctx.abortSignal.aborted) {
      throw new Error('Pipeline run cancelled');
    }
    const relativePath = toPosixPath(path.relative(ctx.projectPaths.root, outPath));
    const manifest = await inspectProjectAssets(
      ctx.projectPaths,
      { thumbsPerVideo: 6 },
      ctx.settings.ffmpeg,
      undefined,
      ctx.abortSignal,
    );
    const assetItem = manifest.assets.find((a) => a.relativePath === relativePath) || {
      id: relativePath.replace(/[^a-zA-Z0-9_-]/g, '_'),
      name: path.basename(outPath),
      relativePath,
      kind: 'video' as const,
      sizeBytes: fs.statSync(outPath).size,
      durationSec: actualDuration,
      modifiedAt: new Date().toISOString(),
    };

    ctx.emitProgress(1, `AI 视频素材已入库并抽帧：${relativePath}`, 'media', 'success');

    return {
      outputs: {
        asset: assetItem,
        relativePath,
        durationSec: assetItem.durationSec || actualDuration,
        adapterUsed,
        isFallback,
      },
      summary: `${path.basename(outPath)} · ${actualDuration}s`,
    };
  },
};
