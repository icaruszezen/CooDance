import { StartInputVarDef } from '../../types/index.js';
import { NodeModuleDefinition } from '../contract.js';

export const startNodeModule: NodeModuleDefinition = {
  meta: {
    type: 'control.start',
    category: 'control',
    title: '开始 / 输入',
    titleEn: 'Start / Input',
    description: '定义流水线启动入参、默认主题，并支持引用同工程其他流水线的最新产出。',
    descriptionEn:
      'Defines pipeline trigger inputs, defaults, and optional cross-pipeline artifact references.',
    icon: 'Play',
    accentColor: '#10b981',
    inputs: [],
    outputs: [
      { key: 'topic', label: '视频主题', labelEn: 'Topic', type: 'string' },
      { key: 'theme', label: '视觉主题', labelEn: 'Theme', type: 'string' },
      { key: 'variables', label: '全部输入变量', labelEn: 'All Inputs', type: 'json' },
    ],
    configFields: [
      {
        key: 'topic',
        label: '默认视频主题',
        labelEn: 'Default Video Topic',
        type: 'text',
        defaultValue: 'CooDance 自动化视频流水线演示',
        placeholder: '输入本期视频主题或需求说明...',
      },
      {
        key: 'theme',
        label: '视觉主题',
        labelEn: 'Visual Theme',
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
        label: '画幅规格',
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
        key: 'variables',
        label: '自定义入参 / 跨流水线引用',
        labelEn: 'Custom Variables / Pipeline Refs',
        type: 'start-variables',
        defaultValue: [],
      },
    ],
    defaultConfig: {
      topic: 'CooDance 模块化视频制作演示',
      theme: 'obsidian-studio',
      aspectRatio: '16:9',
      variables: [],
    },
  },
  async execute(ctx) {
    const cfg = ctx.node.config || {};
    const vars = Array.isArray(cfg.variables) ? (cfg.variables as StartInputVarDef[]) : [];

    const outputs: Record<string, unknown> = {
      topic:
        ctx.triggerInputs.topic !== undefined
          ? ctx.triggerInputs.topic
          : typeof cfg.topic === 'string'
            ? ctx.interpolateText(cfg.topic)
            : '',
      theme:
        ctx.triggerInputs.theme !== undefined
          ? ctx.triggerInputs.theme
          : String(cfg.theme || ctx.settings.pipeline.defaultTheme || 'obsidian-studio'),
      aspectRatio:
        ctx.triggerInputs.aspectRatio !== undefined
          ? ctx.triggerInputs.aspectRatio
          : String(cfg.aspectRatio || '16:9'),
    };

    const customValues: Record<string, unknown> = {};
    for (const v of vars) {
      if (!v?.key) continue;
      let val: unknown;
      if (ctx.triggerInputs[v.key] !== undefined) {
        val = ctx.triggerInputs[v.key];
      } else if (v.pipelineRef && v.pipelineRef.trim()) {
        val = ctx.resolveExpression(v.pipelineRef.trim());
      } else {
        val = v.defaultValue;
      }
      outputs[v.key] = val;
      customValues[v.key] = val;
    }

    outputs.variables = {
      ...customValues,
      topic: outputs.topic,
      theme: outputs.theme,
      aspectRatio: outputs.aspectRatio,
    };

    ctx.emitProgress(1, `已加载启动参数：主题「${String(outputs.topic || '默认')}」`, 'start', 'success');

    return {
      outputs,
      summary: `主题: ${String(outputs.topic || '未填写')} · ${String(outputs.aspectRatio)}`,
    };
  },
};
