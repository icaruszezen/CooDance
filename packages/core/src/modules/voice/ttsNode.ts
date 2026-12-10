import fs from 'node:fs';
import path from 'node:path';
import { TtsProviderId } from '../../types/index.js';
import { runTtsPipeline } from './ttsPipeline.js';
import { NodeModuleDefinition } from '../contract.js';

export const ttsNodeModule: NodeModuleDefinition = {
  meta: {
    type: 'voice.tts',
    category: 'voice',
    title: 'TTS 语音合成与气口裁切',
    titleEn: 'TTS Synthesis & RMS Trim',
    description:
      '逐句合成配音（豆包 2.0 / Edge-TTS / 本地离线），共享工程级 SHA-256 哈希缓存与 10ms RMS 气口裁切，输出 voiceover.mp3、毫秒级时间轴与 SRT 字幕。',
    descriptionEn:
      'Per-sentence TTS synthesis with shared SHA-256 caching and 10ms RMS silence/breath trimming, outputting voiceover, timeline, and SRT.',
    icon: 'Mic',
    accentColor: '#3b82f6',
    workbench: 'voice',
    inputs: [{ key: 'script', label: '口播文案', labelEn: 'Script', type: 'script' }],
    outputs: [
      { key: 'timeline', label: '配音时间轴', labelEn: 'Audio Timeline', type: 'audio_timeline' },
      { key: 'voiceoverFile', label: '配音 MP3 路径', labelEn: 'Voiceover Path', type: 'string' },
      { key: 'subtitlesFile', label: 'SRT 字幕路径', labelEn: 'SRT Path', type: 'string' },
      { key: 'durationSec', label: '总时长 (秒)', labelEn: 'Duration (sec)', type: 'number' },
      { key: 'sentences', label: '带时间戳分句数组', labelEn: 'Timed Sentences', type: 'array' },
    ],
    configFields: [
      {
        key: 'provider',
        label: '语音合成引擎',
        labelEn: 'TTS Provider',
        type: 'select',
        defaultValue: 'auto',
        options: [
          { value: 'auto', label: '跟随全局设置 (Auto)' },
          { value: 'doubao', label: '火山引擎豆包 2.0 (seed-tts-2.0)' },
          { value: 'edge', label: '免费 Edge-TTS' },
          { value: 'local', label: '本地离线演示语音' },
        ],
      },
      {
        key: 'voice',
        label: '音色 ID（留空使用引擎默认音色）',
        labelEn: 'Voice ID',
        type: 'text',
        defaultValue: '',
        placeholder: '如 zh_male_m191_uranus_bigtts / zh-CN-XiaoxiaoNeural',
      },
      {
        key: 'speed',
        label: '语速倍率',
        labelEn: 'Speed Ratio',
        type: 'number',
        defaultValue: 1.05,
        min: 0.75,
        max: 1.5,
        step: 0.05,
      },
      {
        key: 'silenceThresholdDb',
        label: '静音裁切阈值 (dBFS)',
        labelEn: 'Silence Threshold (dBFS)',
        type: 'number',
        defaultValue: -38,
        min: -60,
        max: -20,
        step: 1,
      },
      {
        key: 'maxInternalPauseMs',
        label: '句中最大气口 (ms)',
        labelEn: 'Max Internal Breath (ms)',
        type: 'number',
        defaultValue: 240,
        min: 80,
        max: 800,
        step: 20,
      },
      {
        key: 'forceRegenerate',
        label: '忽略 SHA-256 哈希缓存强制重跑',
        labelEn: 'Force Regenerate',
        type: 'boolean',
        defaultValue: false,
      },
    ],
    defaultConfig: {
      provider: 'auto',
      voice: '',
      speed: 1.05,
      silenceThresholdDb: -38,
      maxInternalPauseMs: 240,
      forceRegenerate: false,
    },
  },
  async execute(ctx) {
    const cfg = ctx.node.config || {};
    const incomingScript =
      typeof ctx.inputs.script === 'string' && ctx.inputs.script.trim()
        ? ctx.inputs.script.trim()
        : '';

    fs.mkdirSync(path.dirname(ctx.pipelinePaths.scriptFile), { recursive: true });
    if (incomingScript) {
      fs.writeFileSync(ctx.pipelinePaths.scriptFile, `${incomingScript}\n`, 'utf8');
    }

    if (!fs.existsSync(ctx.pipelinePaths.scriptFile)) {
      throw new Error('TTS 节点缺少口播文案：请连接上游文案节点或在工作台编写 script.txt。');
    }

    const rawProvider = String(cfg.provider || 'auto');
    let provider: TtsProviderId =
      rawProvider === 'doubao' || rawProvider === 'edge' || rawProvider === 'local'
        ? rawProvider
        : ctx.settings.tts.defaultProvider || 'doubao';

    if (ctx.fromAgent && provider === 'doubao' && !ctx.settings.mcp.allowPaidTtsFromAgent) {
      ctx.emitProgress(
        0.03,
        '受 MCP 成本护栏保护（allowPaidTtsFromAgent=false），已自动切换为免费 Edge-TTS / 本地语音。',
        'tts',
        'warn',
      );
      provider = 'edge';
    }

    const voice =
      typeof cfg.voice === 'string' && cfg.voice.trim()
        ? cfg.voice.trim()
        : provider === 'edge'
          ? ctx.settings.tts.edge.voice
          : provider === 'doubao'
            ? ctx.settings.tts.doubao.voiceType
            : 'studio-warm-zh';

    const toFiniteOr = (val: unknown, fallback: number): number => {
      if (val === undefined || val === null || typeof val === 'boolean') return fallback;
      if (typeof val === 'string' && val.trim() === '') return fallback;
      const n = Number(val);
      return Number.isFinite(n) ? n : fallback;
    };

    const timeline = await runTtsPipeline(
      ctx.scopedPaths,
      {
        provider,
        voice,
        speed: toFiniteOr(cfg.speed, ctx.settings.tts.defaultSpeed ?? 1.05),
        silenceThresholdDb: toFiniteOr(cfg.silenceThresholdDb, ctx.settings.tts.silenceThresholdDb ?? -38),
        maxInternalPauseMs: toFiniteOr(cfg.maxInternalPauseMs, ctx.settings.tts.maxInternalPauseMs ?? 240),
        paragraphPauseMs: ctx.settings.tts.paragraphPauseMs,
        sentencePauseMs: ctx.settings.tts.sentencePauseMs,
        forceRegenerate: Boolean(cfg.forceRegenerate),
        doubaoAppId: ctx.settings.tts.doubao.appId,
        doubaoAccessToken: ctx.settings.tts.doubao.accessToken,
        doubaoResourceId: ctx.settings.tts.doubao.resourceId,
        doubaoEndpoint: ctx.settings.tts.doubao.endpoint,
      },
      ctx.settings.ffmpeg,
      (stage, progress, message, level) => {
        ctx.emitProgress(progress, message, stage, level);
      },
      ctx.abortSignal,
    );

    return {
      outputs: {
        timeline,
        voiceoverFile: timeline.voiceoverFile,
        subtitlesFile: timeline.subtitlesFile,
        durationSec: timeline.totalDurationSec,
        sentences: timeline.sentences,
        provider: timeline.provider,
      },
      summary: `${timeline.totalDurationSec.toFixed(1)}s · ${timeline.sentences.length} 句 (${timeline.provider})`,
    };
  },
};
