import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ImageProviderAdapterId } from '../../types/index.js';
import { ensureProjectDirs, toPosixPath } from '../../infra/paths.js';
import { generateAiImage } from '../../providers/image/imageProviders.js';
import { inspectProjectAssets } from './inspectAssets.js';
import { NodeModuleDefinition } from '../contract.js';

export const aiImageGenNodeModule: NodeModuleDefinition = {
  meta: {
    type: 'media.ai-image',
    category: 'media',
    title: 'AI 生图',
    titleEn: 'AI Image Generator',
    description:
      '调用 OpenAI Images 兼容接口或火山方舟 Seedream 生成视觉画面（无密钥自动离线 SVG 兜底），自动入库至工程共享 assets/ai-images/，可嵌套于 Iterator 中逐镜批量生图。',
    descriptionEn:
      'Generates visual assets via OpenAI Images or Volcengine Ark Seedream (with offline SVG fallback) into shared assets/ai-images/.',
    icon: 'ImagePlus',
    accentColor: '#a855f7',
    workbench: 'assets',
    inputs: [
      { key: 'prompt', label: '画面提示词', labelEn: 'Prompt', type: 'string' },
    ],
    outputs: [
      { key: 'asset', label: '生成素材项', labelEn: 'Generated Asset', type: 'asset_ref' },
      { key: 'relativePath', label: '素材相对路径', labelEn: 'Asset Path', type: 'string' },
    ],
    configFields: [
      {
        key: 'promptTemplate',
        label: '提示词模板（支持 {{item.note}} / {{item.text}} / {{start.topic}}）',
        labelEn: 'Prompt Template',
        type: 'textarea',
        defaultValue: '{{item.note}} {{item.text}}',
        placeholder: '输入画面描述或变量引用...',
        supportsVariables: true,
      },
      {
        key: 'style',
        label: '视觉风格修饰',
        labelEn: 'Visual Style',
        type: 'text',
        defaultValue: 'minimalist dark studio tech illustration, crisp lighting, 16:9 composition',
      },
      {
        key: 'adapter',
        label: '生图 Provider 适配器',
        labelEn: 'Image Adapter',
        type: 'select',
        defaultValue: 'auto',
        options: [
          { value: 'auto', label: '跟随全局设置 (Auto)' },
          { value: 'openai-compatible', label: 'OpenAI Images 兼容接口' },
          { value: 'volc-ark', label: '火山方舟豆包 Seedream' },
          { value: 'local-fallback', label: '离线程序化视觉插画 (免密钥)' },
        ],
      },
      {
        key: 'size',
        label: '图片尺寸',
        labelEn: 'Image Size',
        type: 'select',
        defaultValue: '1792x1024',
        options: [
          { value: '1792x1024', label: '16:9 宽屏 (1792×1024)' },
          { value: '1280x720', label: '16:9 标准 (1280×720)' },
          { value: '1024x1792', label: '9:16 竖屏 (1024×1792)' },
          { value: '1024x1024', label: '1:1 方形 (1024×1024)' },
        ],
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
        label: '相同提示词命中缓存直接复用',
        labelEn: 'Reuse Hash Cache',
        type: 'boolean',
        defaultValue: true,
      },
    ],
    defaultConfig: {
      promptTemplate: '{{item.note}} {{item.text}}',
      style: 'minimalist dark studio tech illustration, crisp lighting, 16:9 composition',
      adapter: 'auto',
      size: '1792x1024',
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
    const interpolated = templateStr ? ctx.interpolateText(templateStr).trim() : '';
    const prompt =
      interpolated ||
      (typeof ctx.inputs.prompt === 'string' ? ctx.inputs.prompt.trim() : '') ||
      String(ctx.triggerInputs.topic || 'CooDance Visual Scene');
    const style = ctx.interpolateText(String(cfg.style || ''));
    const size = String(cfg.size || '1792x1024');
    const model = typeof cfg.model === 'string' && cfg.model.trim() ? cfg.model.trim() : undefined;

    const rawAdapter = String(cfg.adapter || 'auto');
    let adapter: ImageProviderAdapterId =
      rawAdapter === 'openai-compatible' ||
      rawAdapter === 'volc-ark' ||
      rawAdapter === 'local-fallback'
        ? rawAdapter
        : ctx.settings.aiMedia.image.defaultAdapter || 'openai-compatible';

    if (ctx.fromAgent && adapter !== 'local-fallback' && !ctx.settings.mcp.allowPaidAiMediaFromAgent) {
      ctx.emitProgress(
        0.1,
        '受 MCP 成本护栏保护（allowPaidAiMediaFromAgent=false），AI 生图降级为离线视觉插画。',
        'media',
        'warn',
      );
      adapter = 'local-fallback';
    }

    const hasCreds =
      adapter === 'volc-ark'
        ? Boolean(ctx.settings.aiMedia.image.volcArk.apiKey.trim())
        : adapter === 'openai-compatible'
          ? Boolean((ctx.settings.aiMedia.image.openai.apiKey || ctx.settings.ai.apiKey || '').trim())
          : false;
    const lookupAdapter: ImageProviderAdapterId =
      adapter === 'local-fallback' || !hasCreds ? 'local-fallback' : adapter;

    const hashForAdapter = (adapterKey: ImageProviderAdapterId) =>
      crypto
        .createHash('sha256')
        .update(JSON.stringify({ prompt, style, size, adapter: adapterKey, model }))
        .digest('hex')
        .slice(0, 12);

    const lookupHash = hashForAdapter(lookupAdapter);
    const candidateExts =
      lookupAdapter === 'local-fallback' ? ['svg', 'png', 'jpg', 'webp'] : ['png', 'jpg', 'webp'];
    const existingCandidates = candidateExts.map((ext) =>
      path.join(ctx.projectPaths.aiImagesDir, `ai-img-${lookupHash}.${ext}`),
    );
    const cachedFile = cfg.reuseCached !== false ? existingCandidates.find((p) => fs.existsSync(p)) : undefined;

    let savedPath: string;
    let adapterUsed: ImageProviderAdapterId = lookupAdapter;
    let isFallback = lookupAdapter === 'local-fallback';

    if (cachedFile) {
      savedPath = cachedFile;
      isFallback = lookupAdapter === 'local-fallback' || path.extname(cachedFile).toLowerCase() === '.svg';
      ctx.emitProgress(0.8, `命中 AI 生图缓存：${path.basename(cachedFile)}`, 'media', 'info');
    } else {
      ctx.emitProgress(0.2, `正在生成 AI 图片：${prompt.slice(0, 36)}...`, 'media', 'info');
      const generated = await generateAiImage(
        ctx.settings,
        { prompt, style, size, adapter, model },
        (msg, lvl) => ctx.emitProgress(0.35, msg, 'media', lvl || 'info'),
        ctx.abortSignal,
      );
      adapterUsed = generated.adapterUsed;
      isFallback = generated.isFallback;
      const saveHash = hashForAdapter(generated.adapterUsed);
      savedPath = path.join(ctx.projectPaths.aiImagesDir, `ai-img-${saveHash}.${generated.extension}`);
      const tmpSaved = `${savedPath}.tmp-${crypto.randomBytes(4).toString('hex')}`;
      try {
        fs.writeFileSync(tmpSaved, generated.buffer);
        fs.renameSync(tmpSaved, savedPath);
      } finally {
        if (fs.existsSync(tmpSaved)) {
          try {
            fs.unlinkSync(tmpSaved);
          } catch {
            // ignore
          }
        }
      }
      ctx.emitProgress(0.8, generated.note, 'media', generated.isFallback ? 'warn' : 'info');
    }

    if (ctx.abortSignal.aborted) {
      throw new Error('Pipeline run cancelled');
    }
    const relativePath = toPosixPath(path.relative(ctx.projectPaths.root, savedPath));
    const manifest = await inspectProjectAssets(
      ctx.projectPaths,
      { thumbsPerVideo: 4 },
      ctx.settings.ffmpeg,
      undefined,
      ctx.abortSignal,
    );
    const assetItem = manifest.assets.find((a) => a.relativePath === relativePath) || {
      id: relativePath.replace(/[^a-zA-Z0-9_-]/g, '_'),
      name: path.basename(savedPath),
      relativePath,
      kind: 'image' as const,
      sizeBytes: fs.statSync(savedPath).size,
      modifiedAt: new Date().toISOString(),
    };

    ctx.emitProgress(1, `AI 图片已入库：${relativePath}`, 'media', 'success');

    return {
      outputs: {
        asset: assetItem,
        relativePath,
        adapterUsed,
        isFallback,
        prompt,
      },
      summary: `${path.basename(savedPath)} (${isFallback ? '离线兜底' : adapterUsed})`,
    };
  },
};
