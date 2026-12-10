import { ConditionRule } from '../../types/index.js';
import { NodeModuleDefinition } from '../contract.js';

function toFiniteNumber(val: unknown): number | null {
  if (val === null || val === undefined || typeof val === 'boolean') return null;
  if (typeof val === 'string' && val.trim() === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function getNestedValue(root: unknown, dotPath: string): unknown {
  let curr: unknown = root;
  for (const part of dotPath.split('.').filter(Boolean)) {
    if (curr === null || curr === undefined) return undefined;
    if (Array.isArray(curr)) {
      const idx = Number(part);
      curr = Number.isInteger(idx) ? curr[idx] : undefined;
    } else if (typeof curr === 'object') {
      if (!Object.prototype.hasOwnProperty.call(curr, part)) return undefined;
      curr = (curr as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return curr;
}

function evaluateRule(left: unknown, operator: ConditionRule['operator'], rightRaw?: string): boolean {
  const leftStr = left === undefined || left === null ? '' : String(left);
  const rightStr = rightRaw ?? '';

  switch (operator) {
    case 'eq':
      return leftStr === rightStr || left === rightRaw;
    case 'neq':
      return leftStr !== rightStr;
    case 'contains':
      return Array.isArray(left)
        ? left.includes(rightStr)
        : leftStr.toLowerCase().includes(rightStr.toLowerCase());
    case 'not_contains':
      return Array.isArray(left)
        ? !left.includes(rightStr)
        : !leftStr.toLowerCase().includes(rightStr.toLowerCase());
    case 'gt': {
      const l = toFiniteNumber(left);
      const r = toFiniteNumber(rightStr);
      return l !== null && r !== null && l > r;
    }
    case 'gte': {
      const l = toFiniteNumber(left);
      const r = toFiniteNumber(rightStr);
      return l !== null && r !== null && l >= r;
    }
    case 'lt': {
      const l = toFiniteNumber(left);
      const r = toFiniteNumber(rightStr);
      return l !== null && r !== null && l < r;
    }
    case 'lte': {
      const l = toFiniteNumber(left);
      const r = toFiniteNumber(rightStr);
      return l !== null && r !== null && l <= r;
    }
    case 'is_empty':
      if (left === undefined || left === null) return true;
      if (typeof left === 'string') return left.trim().length === 0;
      if (Array.isArray(left)) return left.length === 0;
      if (typeof left === 'object') return Object.keys(left as object).length === 0;
      return false;
    case 'is_not_empty':
      return !evaluateRule(left, 'is_empty', rightRaw);
    case 'truthy':
      return Boolean(left) && left !== 'false' && left !== '0';
    default:
      return false;
  }
}

export const conditionNodeModule: NodeModuleDefinition = {
  meta: {
    type: 'control.condition',
    category: 'control',
    title: '条件分支 (IF/ELSE)',
    titleEn: 'Condition (IF/ELSE)',
    description: '基于上游变量值进行条件判断，激活命中分支（true/false）并自动跳过未命中分支。',
    descriptionEn:
      'Evaluates conditional rules against upstream variables and routes execution to matching branch handles.',
    icon: 'GitBranch',
    accentColor: '#14b8a6',
    inputs: [{ key: 'value', label: '待判断输入', labelEn: 'Value', type: 'any' }],
    outputs: [
      { key: 'true', label: '满足条件 (IF)', labelEn: 'IF (True)', type: 'boolean' },
      { key: 'false', label: '否则 (ELSE)', labelEn: 'ELSE (False)', type: 'boolean' },
    ],
    configFields: [
      {
        key: 'rules',
        label: '分支条件规则',
        labelEn: 'Condition Rules',
        type: 'condition-rules',
        defaultValue: [
          {
            id: 'rule-1',
            label: 'IF 命中',
            leftExpr: '{{value}}',
            operator: 'is_not_empty',
            rightValue: '',
            handle: 'true',
          },
        ],
      },
      {
        key: 'logicalOperator',
        label: '多规则组合方式',
        labelEn: 'Logical Combinator',
        type: 'select',
        defaultValue: 'and',
        options: [
          { value: 'and', label: '全部满足 (AND)' },
          { value: 'or', label: '满足任一 (OR)' },
        ],
      },
    ],
    defaultConfig: {
      logicalOperator: 'and',
      rules: [
        {
          id: 'rule-1',
          label: 'IF 命中',
          leftExpr: '{{value}}',
          operator: 'is_not_empty',
          rightValue: '',
          handle: 'true',
        },
      ],
    },
  },
  async execute(ctx) {
    const cfg = ctx.node.config || {};
    const rules = Array.isArray(cfg.rules) ? (cfg.rules as ConditionRule[]) : [];
    const logical = cfg.logicalOperator === 'or' ? 'or' : 'and';

    const evaluations = rules.map((rule) => {
      const trimmedLeft = (rule.leftExpr || '').trim();
      const valueExprMatch = /^\{\{\s*value(?:\.([^{}]+?))?\s*\}\}$/.exec(trimmedLeft);
      const leftVal = valueExprMatch
        ? valueExprMatch[1]
          ? getNestedValue(ctx.inputs.value, valueExprMatch[1])
          : ctx.inputs.value
        : ctx.resolveExpression(trimmedLeft);
      const rightVal =
        typeof rule.rightValue === 'string' && rule.rightValue.includes('{{')
          ? String(ctx.interpolateText(rule.rightValue))
          : rule.rightValue;
      return evaluateRule(leftVal, rule.operator, rightVal);
    });

    const matched =
      evaluations.length === 0
        ? Boolean(ctx.inputs.value)
        : logical === 'and'
          ? evaluations.every(Boolean)
          : evaluations.some(Boolean);

    const activeHandle = matched ? 'true' : 'false';
    ctx.emitProgress(1, `条件评估结果：${matched ? 'IF 命中 (true)' : '走 ELSE 分支 (false)'}`, 'condition', 'info');

    return {
      outputs: {
        matched,
        branch: activeHandle,
        true: matched,
        false: !matched,
        value: ctx.inputs.value,
      },
      activeHandles: [activeHandle],
      summary: matched ? '命中 IF (true)' : '走 ELSE (false)',
    };
  },
};
