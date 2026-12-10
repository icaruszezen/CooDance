import { SfxPresetId } from './generateSfx.js';
import { fetchAndSaveLogo } from './fetchLogo.js';
import { fetchAndSaveLottie } from './fetchLottie.js';
import { generateProjectSfx } from './generateSfx.js';
import { inspectProjectAssets } from './inspectAssets.js';
import { NodeModuleDefinition } from '../contract.js';

function parseList(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val.map((v) => String(v).trim()).filter(Boolean);
  }
  if (typeof val === 'string') {
    return val
      .split(/[,，\r\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

export const assetWorkshopNodeModule: NodeModuleDefinition = {
  meta: {
    type: 'media.asset-workshop',
    category: 'media',
    title: '内置素材工坊 (Logo/Lottie/SFX)',
    titleEn: 'Built-in Asset Workshop',
    description:
      '自动检索拉取品牌矢量 Logo（simple-icons / @lobehub）、内置 Lottie 动效与纯 DSP 无版权转场音效，存入工程共享 assets/ 目录。',
    descriptionEn:
      'Enriches shared project assets/ with brand vector logos, Lottie motion presets, and procedural DSP sound effects.',
    icon: 'Wand2',
    accentColor: '#8b5cf6',
    workbench: 'assets',
    inputs: [],
    outputs: [
      { key: 'manifest', label: '刷新后素材清单', labelEn: 'Assets Manifest', type: 'asset_list' },
      { key: 'logos', label: '已拉取 Logo', labelEn: 'Fetched Logos', type: 'array' },
      { key: 'lotties', label: '已拉取 Lottie', labelEn: 'Fetched Lotties', type: 'array' },
      { key: 'sfx', label: '已生成音效', labelEn: 'Generated SFX', type: 'array' },
    ],
    configFields: [
      {
        key: 'logos',
        label: '品牌 Logo 关键词 / URL（逗号分隔）',
        labelEn: 'Brand Logos (comma-separated)',
        type: 'string-array',
        defaultValue: [],
        placeholder: '如 react, docker, openai',
      },
      {
        key: 'lotties',
        label: 'Lottie 动效预设（逗号分隔）',
        labelEn: 'Lottie Presets',
        type: 'string-array',
        defaultValue: ['pulse-ring', 'check-badge'],
        placeholder: 'pulse-ring, sparkle-burst, check-badge, audio-bars, rocket-launch, fire-glow',
      },
      {
        key: 'sfxPresets',
        label: 'DSP 无版权音效预设（逗号分隔）',
        labelEn: 'DSP SFX Presets',
        type: 'string-array',
        defaultValue: ['whoosh', 'pop', 'chime', 'success'],
        placeholder: 'whoosh, pop, click, chime, swoosh, typing, riser, success, notification, impact',
      },
    ],
    defaultConfig: {
      logos: [],
      lotties: ['pulse-ring', 'check-badge'],
      sfxPresets: ['whoosh', 'pop', 'chime', 'success'],
    },
  },
  async execute(ctx) {
    if (ctx.abortSignal.aborted) {
      throw new Error('Pipeline run cancelled');
    }
    const cfg = ctx.node.config || {};
    const logosReq = parseList(cfg.logos);
    const lottiesReq = parseList(cfg.lotties);
    const sfxReq = parseList(cfg.sfxPresets) as SfxPresetId[];

    const logosOut: Array<{ name: string; relativePath: string }> = [];
    const lottiesOut: Array<{ name: string; relativePath: string }> = [];
    let sfxOut: Array<{ id: string; relativePath: string }> = [];

    ctx.emitProgress(0.1, '开始执行内置素材工坊扩展...', 'workshop', 'info');

    for (const q of logosReq) {
      if (ctx.abortSignal.aborted) {
        throw new Error('Pipeline run cancelled');
      }
      try {
        const res = await fetchAndSaveLogo(ctx.projectPaths, q, undefined, ctx.abortSignal);
        logosOut.push({ name: res.name, relativePath: res.relativePath });
      } catch (err) {
        if (ctx.abortSignal.aborted) {
          throw err;
        }
        ctx.emitProgress(
          0.3,
          `Logo "${q}" 拉取跳过: ${err instanceof Error ? err.message : String(err)}`,
          'workshop',
          'warn',
        );
      }
    }

    for (const preset of lottiesReq) {
      if (ctx.abortSignal.aborted) {
        throw new Error('Pipeline run cancelled');
      }
      try {
        const res = await fetchAndSaveLottie(ctx.projectPaths, preset, undefined, ctx.abortSignal);
        lottiesOut.push({ name: res.name, relativePath: res.relativePath });
      } catch (err) {
        if (ctx.abortSignal.aborted) {
          throw err;
        }
        ctx.emitProgress(
          0.55,
          `Lottie "${preset}" 拉取跳过: ${err instanceof Error ? err.message : String(err)}`,
          'workshop',
          'warn',
        );
      }
    }

    if (ctx.abortSignal.aborted) {
      throw new Error('Pipeline run cancelled');
    }

    if (sfxReq.length > 0) {
      const generated = generateProjectSfx(ctx.projectPaths, sfxReq);
      sfxOut = generated.map((g) => ({ id: g.preset, relativePath: g.relativePath }));
    }

    if (ctx.abortSignal.aborted) {
      throw new Error('Pipeline run cancelled');
    }

    const manifest = await inspectProjectAssets(
      ctx.projectPaths,
      { thumbsPerVideo: 6 },
      ctx.settings.ffmpeg,
      undefined,
      ctx.abortSignal,
    );

    if (ctx.abortSignal.aborted) {
      throw new Error('Pipeline run cancelled');
    }

    ctx.emitProgress(
      1,
      `素材工坊完成：Logo ${logosOut.length} / Lottie ${lottiesOut.length} / SFX ${sfxOut.length}`,
      'workshop',
      'success',
    );

    return {
      outputs: {
        manifest,
        logos: logosOut,
        lotties: lottiesOut,
        sfx: sfxOut,
      },
      summary: `Logo ${logosOut.length} · Lottie ${lottiesOut.length} · SFX ${sfxOut.length}`,
    };
  },
};
