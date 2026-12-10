import { NodeModuleDefinition } from '../contract.js';

function toFiniteNumberOr(val: unknown, fallback: number): number {
  if (val === undefined || val === null || typeof val === 'boolean') return fallback;
  if (typeof val === 'string' && val.trim() === '') return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeIterableItems(raw: unknown, maxItems: number): unknown[] {
  let list: unknown[] = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj.sentences)) {
      list = obj.sentences;
    } else if (Array.isArray(obj.scenes)) {
      list = obj.scenes;
    } else if (Array.isArray(obj.assets)) {
      list = obj.assets;
    } else if (Array.isArray(obj.items)) {
      list = obj.items;
    } else {
      list = Object.values(obj);
    }
  } else if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        list = parsed;
      } else if (parsed && typeof parsed === 'object') {
        return normalizeIterableItems(parsed, maxItems);
      } else {
        list = [parsed];
      }
    } catch {
      list = raw
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => s && !s.startsWith('#') && !s.startsWith('//'));
    }
  }
  return maxItems > 0 ? list.slice(0, maxItems) : list;
}

export const iteratorNodeModule: NodeModuleDefinition = {
  meta: {
    type: 'control.iterator',
    category: 'control',
    title: '批量遍历容器 (Iterator)',
    titleEn: 'Iterator (Sub-flow Group)',
    description:
      'Dify 风格容器子流节点：按数组逐项遍历执行内部子 DAG（支持在子节点内使用 {{item}} 与 {{index}}），自动汇总全部产出。',
    descriptionEn:
      'Dify-style sub-flow group container that iterates over an array, executing inner child nodes with {{item}} and {{index}}.',
    icon: 'Repeat',
    accentColor: '#06b6d4',
    isContainer: true,
    inputs: [
      {
        key: 'items',
        label: '待遍历列表',
        labelEn: 'Items Array',
        type: 'array',
        required: true,
        description: '可绑定口播句子数组、分镜列表或任意 JSON 数组',
      },
    ],
    outputs: [
      { key: 'results', label: '遍历汇总结果', labelEn: 'Results', type: 'array' },
      { key: 'assets', label: '生成的素材集合', labelEn: 'Collected Assets', type: 'asset_list' },
      { key: 'count', label: '成功数量', labelEn: 'Count', type: 'number' },
    ],
    configFields: [
      {
        key: 'itemsExpr',
        label: '遍历列表表达式（可选覆写连线）',
        labelEn: 'Items Expression',
        type: 'text',
        defaultValue: '',
        placeholder: '例如 {{script_gen.sentences}}',
        supportsVariables: true,
      },
      {
        key: 'concurrency',
        label: '子流并发数',
        labelEn: 'Concurrency',
        type: 'number',
        defaultValue: 2,
        min: 1,
        max: 8,
        step: 1,
      },
      {
        key: 'maxItems',
        label: '最大遍历条数（防误刷费用，0=不限）',
        labelEn: 'Max Items Limit (0 = unlimited)',
        type: 'number',
        defaultValue: 8,
        min: 0,
        max: 100,
        step: 1,
      },
      {
        key: 'errorStrategy',
        label: '单项失败处理策略',
        labelEn: 'Error Strategy',
        type: 'select',
        defaultValue: 'skip-failed',
        options: [
          { value: 'skip-failed', label: '跳过失败项继续汇总 (Skip Failed)' },
          { value: 'fail-fast', label: '任一项失败立即中断 (Fail Fast)' },
        ],
      },
    ],
    defaultConfig: {
      itemsExpr: '',
      concurrency: 2,
      maxItems: 8,
      errorStrategy: 'skip-failed',
    },
  },
  async execute(ctx) {
    const cfg = ctx.node.config || {};
    const maxItems = Math.max(0, Math.floor(toFiniteNumberOr(cfg.maxItems, 8)));
    const concurrency = Math.max(1, Math.min(8, Math.floor(toFiniteNumberOr(cfg.concurrency, 2))));
    const errorStrategy = cfg.errorStrategy === 'fail-fast' ? 'fail-fast' : 'skip-failed';

    const rawItems =
      typeof cfg.itemsExpr === 'string' && cfg.itemsExpr.trim()
        ? ctx.resolveExpression(cfg.itemsExpr.trim())
        : ctx.inputs.items;

    const items = normalizeIterableItems(rawItems, maxItems);
    if (items.length === 0) {
      ctx.emitProgress(1, '遍历列表为空，直接输出空数组。', 'iterator', 'warn');
      return {
        outputs: { results: [], assets: [], count: 0 },
        summary: '0 项（空列表）',
        iterationStats: { total: 0, completed: 0, failed: 0 },
      };
    }

    if (!ctx.executeSubflow) {
      throw new Error('Iterator node requires DAG subflow executor support.');
    }

    ctx.emitProgress(0.05, `开始批量遍历 ${items.length} 项（并发度 ${concurrency}）...`, 'iterator', 'info');

    const iterResults = await ctx.executeSubflow({
      parentNodeId: ctx.node.id,
      items,
      concurrency,
      errorStrategy,
      onItemComplete: (stats) => {
        const pct = 0.08 + (stats.completed / Math.max(1, stats.total)) * 0.88;
        ctx.emitProgress(
          pct,
          `遍历进度 ${stats.completed}/${stats.total}（失败 ${stats.failed}）`,
          'iterator',
          'info',
        );
      },
    });

    const succeeded = iterResults.filter((r) => r.ok);
    const failed = iterResults.filter((r) => !r.ok);
    const flattenedAssets: unknown[] = [];

    for (const r of succeeded) {
      const out = r.outputs || {};
      if (out.asset && typeof out.asset === 'object') {
        flattenedAssets.push(out.asset);
      } else if (Array.isArray(out.assets)) {
        flattenedAssets.push(...out.assets);
      } else {
        // Look through nested child node outputs for any asset_ref
        for (const v of Object.values(out)) {
          if (v && typeof v === 'object' && 'relativePath' in (v as Record<string, unknown>)) {
            flattenedAssets.push(v);
          }
        }
      }
    }

    ctx.emitProgress(
      1,
      `批量遍历完成：成功 ${succeeded.length}/${items.length}，收集素材 ${flattenedAssets.length} 个`,
      'iterator',
      failed.length > 0 ? 'warn' : 'success',
    );

    return {
      outputs: {
        results: succeeded.map((s) => s.outputs),
        allResults: iterResults,
        assets: flattenedAssets,
        count: succeeded.length,
        failedCount: failed.length,
      },
      summary: `成功 ${succeeded.length}/${items.length} 项`,
      iterationStats: {
        total: items.length,
        completed: iterResults.length,
        failed: failed.length,
      },
    };
  },
};
