import { inspectProjectAssets } from './inspectAssets.js';
import { NodeModuleDefinition } from '../contract.js';

export const assetInspectNodeModule: NodeModuleDefinition = {
  meta: {
    type: 'media.asset-inspect',
    category: 'media',
    title: '素材导入与场记抽帧',
    titleEn: 'Asset Import & FFprobe Inspect',
    description:
      '扫描工程共享 assets/ 素材库，执行 FFprobe 规格探测并为录屏/视频均匀抽取场记关键帧，刷新 assets_manifest.json，支持展开素材工作台上传与选帧。',
    descriptionEn:
      'Scans shared project assets/, runs FFprobe inspection and uniform video keyframe extraction, refreshing assets_manifest.json.',
    icon: 'ScanSearch',
    accentColor: '#8b5cf6',
    workbench: 'assets',
    inputs: [
      { key: 'incomingAssets', label: '上游新增素材（可选）', labelEn: 'Incoming Assets', type: 'asset_list' },
    ],
    outputs: [
      { key: 'manifest', label: '完整素材清单', labelEn: 'Assets Manifest', type: 'asset_list' },
      { key: 'assets', label: '素材条目列表', labelEn: 'Assets Array', type: 'array' },
      { key: 'count', label: '素材总数', labelEn: 'Asset Count', type: 'number' },
    ],
    configFields: [
      {
        key: 'thumbsPerVideo',
        label: '每视频均匀抽帧数量',
        labelEn: 'Keyframes per Video',
        type: 'number',
        defaultValue: 6,
        min: 2,
        max: 16,
        step: 1,
      },
      {
        key: 'thumbWidth',
        label: '缩略图宽度 (px)',
        labelEn: 'Thumbnail Width (px)',
        type: 'number',
        defaultValue: 480,
        min: 240,
        max: 960,
        step: 40,
      },
    ],
    defaultConfig: {
      thumbsPerVideo: 6,
      thumbWidth: 480,
    },
  },
  async execute(ctx) {
    if (ctx.abortSignal.aborted) {
      throw new Error('Pipeline run cancelled');
    }
    const cfg = ctx.node.config || {};
    const toFiniteOr = (val: unknown, fallback: number): number => {
      if (val === undefined || val === null || typeof val === 'boolean') return fallback;
      if (typeof val === 'string' && val.trim() === '') return fallback;
      const n = Number(val);
      return Number.isFinite(n) ? n : fallback;
    };
    const thumbsPerVideo = Math.max(2, Math.min(16, Math.round(toFiniteOr(cfg.thumbsPerVideo, 6))));
    const thumbWidth = Math.max(240, Math.min(960, Math.round(toFiniteOr(cfg.thumbWidth, 480))));

    const manifest = await inspectProjectAssets(
      ctx.projectPaths,
      { thumbsPerVideo, thumbWidth },
      ctx.settings.ffmpeg,
      (progress, message) => {
        ctx.emitProgress(progress, message, 'inspect', progress >= 1 ? 'success' : 'info');
      },
      ctx.abortSignal,
    );

    return {
      outputs: {
        manifest,
        assets: manifest.assets,
        count: manifest.assets.length,
      },
      summary: `共 ${manifest.assets.length} 个可用素材`,
    };
  },
};
