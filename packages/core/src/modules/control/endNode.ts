import { EndOutputMapping } from '../../types/index.js';
import { NodeModuleDefinition } from '../contract.js';

export const endNodeModule: NodeModuleDefinition = {
  meta: {
    type: 'control.end',
    category: 'control',
    title: '结束 / 输出',
    titleEn: 'End / Output',
    description: '汇聚并声明本条流水线的最终产出，便于成片展示及被同工程其他流水线引用。',
    descriptionEn:
      'Collects and exposes final pipeline outputs for UI display and cross-pipeline references.',
    icon: 'Flag',
    accentColor: '#10b981',
    inputs: [
      { key: 'video', label: '成片视频', labelEn: 'Video Output', type: 'video_output' },
      { key: 'editPlan', label: '分镜方案', labelEn: 'Edit Plan', type: 'edit_plan' },
      { key: 'timeline', label: '配音时间轴', labelEn: 'Audio Timeline', type: 'audio_timeline' },
      { key: 'script', label: '口播文案', labelEn: 'Script', type: 'script' },
      { key: 'data', label: '其他产物', labelEn: 'Extra Data', type: 'any' },
    ],
    outputs: [{ key: 'result', label: '最终产出汇总', labelEn: 'Final Outputs', type: 'json' }],
    configFields: [
      {
        key: 'outputMappings',
        label: '自定义对外导出变量',
        labelEn: 'Exported Output Mappings',
        type: 'end-outputs',
        defaultValue: [],
      },
    ],
    defaultConfig: {
      outputMappings: [],
    },
  },
  async execute(ctx) {
    const cfg = ctx.node.config || {};
    const mappings = Array.isArray(cfg.outputMappings)
      ? (cfg.outputMappings as EndOutputMapping[])
      : [];

    const aggregated: Record<string, unknown> = {
      ...ctx.inputs,
    };

    for (const m of mappings) {
      if (!m?.key || !m.valueExpr) continue;
      aggregated[m.key] = ctx.resolveExpression(m.valueExpr);
    }

    const keys = Object.keys(aggregated).filter((k) => aggregated[k] !== undefined);
    ctx.emitProgress(1, `流水线执行完成，共汇出 ${keys.length} 项产出`, 'end', 'success');

    return {
      outputs: {
        ...aggregated,
        result: aggregated,
      },
      summary: `产出项: ${keys.join(', ') || '完成'}`,
    };
  },
};
