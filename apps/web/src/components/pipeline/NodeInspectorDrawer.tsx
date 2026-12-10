import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  FastForward,
  Maximize2,
  PauseCircle,
  Play,
  Plus,
  Trash2,
  Variable,
  X,
} from 'lucide-react';
import type {
  NodeConfigFieldDto,
  NodeModuleMetaDto,
  NodeRuntimeStateDto,
  PipelineGraphDto,
  PipelineNodeDto,
  PipelineSummaryDto,
  WorkbenchKindDto,
} from '../../api';
import type { UiLang } from '../../i18n';
import {
  Button,
  FieldLabel,
  SegmentedTabs,
  StudioInput,
  StudioSelect,
  StudioSwitch,
  cn,
} from '../ui';
import { renderModuleIcon } from './nodeIcons';

interface NodeInspectorDrawerProps {
  lang: UiLang;
  graph: PipelineGraphDto;
  node: PipelineNodeDto;
  meta: NodeModuleMetaDto;
  catalogByType: Record<string, NodeModuleMetaDto>;
  runtimeState?: NodeRuntimeStateDto;
  siblingPipelines: PipelineSummaryDto[];
  isPipelineRunning: boolean;
  onChangeNode: (updated: PipelineNodeDto) => void;
  onDeleteNode: (nodeId: string) => void;
  onClose: () => void;
  onRunSingleNode: (nodeId: string) => void;
  onRunFromNode: (nodeId: string) => void;
  onResumeReview: () => void;
  onOpenWorkbench: (nodeId: string, kind: WorkbenchKindDto) => void;
}

export const NodeInspectorDrawer: React.FC<NodeInspectorDrawerProps> = ({
  lang,
  graph,
  node,
  meta,
  catalogByType,
  runtimeState,
  siblingPipelines,
  isPipelineRunning,
  onChangeNode,
  onDeleteNode,
  onClose,
  onRunSingleNode,
  onRunFromNode,
  onResumeReview,
  onOpenWorkbench,
}) => {
  const isZh = lang === 'zh-CN';
  const [tab, setTab] = useState<'config' | 'io'>('config');
  const [stringArrayDrafts, setStringArrayDrafts] = useState<Record<string, string>>({});
  const [numberDrafts, setNumberDrafts] = useState<Record<string, string>>({});

  useEffect(() => {
    setStringArrayDrafts({});
    setNumberDrafts({});
  }, [node.id]);

  const availableVariables = useMemo(() => {
    const vars: Array<{ expr: string; label: string; group: string }> = [];

    if (node.parentId) {
      vars.push(
        { expr: '{{item.note}}', label: 'item.note (分镜视觉备注)', group: 'Iterator' },
        { expr: '{{item.text}}', label: 'item.text (句子口播)', group: 'Iterator' },
        { expr: '{{item}}', label: 'item (当前遍历项)', group: 'Iterator' },
        { expr: '{{index}}', label: 'index (序号)', group: 'Iterator' },
      );
    }

    for (const other of graph.nodes) {
      if (other.id === node.id) continue;
      if (other.parentId && other.parentId !== node.parentId) continue;
      const otherMeta = catalogByType[other.type];
      if (!otherMeta) continue;
      for (const out of otherMeta.outputs) {
        vars.push({
          expr: `{{${other.id}.${out.key}}}`,
          label: `${other.label}.${isZh ? out.label : out.labelEn}`,
          group: other.label,
        });
      }
    }

    for (const sib of siblingPipelines) {
      if (sib.id === graph.id) continue;
      vars.push(
        { expr: `{{pipeline.${sib.id}.script}}`, label: `${sib.name} → script`, group: '跨流水线' },
        { expr: `{{pipeline.${sib.id}.timeline}}`, label: `${sib.name} → timeline`, group: '跨流水线' },
        { expr: `{{pipeline.${sib.id}.editPlan}}`, label: `${sib.name} → editPlan`, group: '跨流水线' },
        { expr: `{{pipeline.${sib.id}.video}}`, label: `${sib.name} → video`, group: '跨流水线' },
      );
    }

    return vars;
  }, [graph, node.id, node.parentId, catalogByType, siblingPipelines, isZh]);

  const updateConfig = (key: string, value: unknown) => {
    onChangeNode({
      ...node,
      config: {
        ...(node.config || {}),
        [key]: value,
      },
    });
  };

  const updateInputBinding = (portKey: string, expr: string) => {
    const nextInputs = { ...(node.inputs || {}) };
    if (!expr.trim()) {
      delete nextInputs[portKey];
    } else {
      nextInputs[portKey] = expr;
    }
    onChangeNode({
      ...node,
      inputs: nextInputs,
    });
  };

  const renderField = (field: NodeConfigFieldDto) => {
    const val = node.config?.[field.key] ?? field.defaultValue;
    const label = isZh ? field.label : field.labelEn;

    if (field.type === 'boolean') {
      return (
        <div key={field.key} className="flex items-center justify-between gap-2 py-1">
          <span className="text-[11.5px] text-text-secondary leading-snug">{label}</span>
          <StudioSwitch
            checked={Boolean(val)}
            onCheckedChange={(checked) => updateConfig(field.key, checked)}
          />
        </div>
      );
    }

    if (field.type === 'select') {
      return (
        <div key={field.key} className="flex flex-col gap-1">
          <FieldLabel>{label}</FieldLabel>
          <StudioSelect
            value={String(val ?? '')}
            onValueChange={(next) => updateConfig(field.key, next)}
            options={(field.options || []).map((o) => ({
              value: o.value,
              label: isZh ? o.label : o.labelEn || o.label,
            }))}
          />
        </div>
      );
    }

    if (field.type === 'number') {
      const draftKey = `${node.id}:${field.key}`;
      const displayVal =
        draftKey in numberDrafts
          ? numberDrafts[draftKey]
          : val === undefined || val === null
            ? ''
            : String(val);
      return (
        <div key={field.key} className="flex flex-col gap-1">
          <FieldLabel>{label}</FieldLabel>
          <StudioInput
            type="number"
            mono
            value={displayVal}
            min={field.min}
            max={field.max}
            step={field.step}
            onChange={(e) => {
              const raw = e.target.value;
              setNumberDrafts((prev) => ({ ...prev, [draftKey]: raw }));
              if (raw.trim() !== '') {
                const num = Number(raw);
                if (Number.isFinite(num)) {
                  updateConfig(field.key, num);
                }
              }
            }}
            onBlur={() => {
              const raw = numberDrafts[draftKey];
              if (raw !== undefined) {
                const trimmed = raw.trim();
                const num = trimmed === '' ? NaN : Number(trimmed);
                updateConfig(
                  field.key,
                  Number.isFinite(num) ? num : (field.defaultValue ?? 0),
                );
                setNumberDrafts((prev) => {
                  const next = { ...prev };
                  delete next[draftKey];
                  return next;
                });
              }
            }}
          />
        </div>
      );
    }

    if (field.type === 'string-array') {
      const draftKey = `${node.id}:${field.key}`;
      const fallbackStr = Array.isArray(val) ? val.join(', ') : String(val ?? '');
      const displayVal = draftKey in stringArrayDrafts ? stringArrayDrafts[draftKey] : fallbackStr;
      return (
        <div key={field.key} className="flex flex-col gap-1">
          <FieldLabel>{label}</FieldLabel>
          <StudioInput
            value={displayVal}
            placeholder={field.placeholder}
            onChange={(e) => {
              const raw = e.target.value;
              setStringArrayDrafts((prev) => ({ ...prev, [draftKey]: raw }));
              updateConfig(
                field.key,
                raw
                  .split(/[,，]+/)
                  .map((s) => s.trim())
                  .filter(Boolean),
              );
            }}
            onBlur={() => {
              setStringArrayDrafts((prev) => {
                const next = { ...prev };
                delete next[draftKey];
                return next;
              });
            }}
          />
        </div>
      );
    }

    if (field.type === 'condition-rules') {
      const rules = Array.isArray(val)
        ? (val as Array<{
            id: string;
            leftExpr: string;
            operator: string;
            rightValue?: string;
            handle: string;
          }>)
        : [];
      return (
        <div key={field.key} className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <FieldLabel>{label}</FieldLabel>
            <Button
              size="xs"
              variant="ghost"
              onClick={() =>
                updateConfig(field.key, [
                  ...rules,
                  {
                    id: `rule-${Date.now()}`,
                    leftExpr: '{{value}}',
                    operator: 'is_not_empty',
                    rightValue: '',
                    handle: 'true',
                  },
                ])
              }
            >
              <Plus size={11} />
              <span>{isZh ? '添加条件' : 'Add'}</span>
            </Button>
          </div>
          {rules.map((r, idx) => (
            <div
              key={r.id || idx}
              className="p-2 rounded-[7px] bg-canvas border border-border-subtle flex flex-col gap-1.5"
            >
              <div className="flex items-center justify-between text-[10px] text-text-muted">
                <span>Rule #{idx + 1}</span>
                <button
                  type="button"
                  className="text-danger hover:underline cursor-pointer"
                  onClick={() =>
                    updateConfig(
                      field.key,
                      rules.filter((_, i) => i !== idx),
                    )
                  }
                >
                  {isZh ? '移除' : 'Remove'}
                </button>
              </div>
              <StudioInput
                mono
                placeholder="{{node.output}}"
                value={r.leftExpr}
                onChange={(e) => {
                  const next = [...rules];
                  next[idx] = { ...r, leftExpr: e.target.value };
                  updateConfig(field.key, next);
                }}
              />
              <StudioSelect
                value={r.operator}
                onValueChange={(op) => {
                  const next = [...rules];
                  next[idx] = { ...r, operator: op };
                  updateConfig(field.key, next);
                }}
                options={[
                  { value: 'is_not_empty', label: '非空 (is_not_empty)' },
                  { value: 'is_empty', label: '为空 (is_empty)' },
                  { value: 'eq', label: '等于 (==)' },
                  { value: 'neq', label: '不等于 (!=)' },
                  { value: 'contains', label: '包含 (contains)' },
                  { value: 'not_contains', label: '不包含 (not_contains)' },
                  { value: 'gt', label: '大于 (>)' },
                  { value: 'gte', label: '大于等于 (>=)' },
                  { value: 'lt', label: '小于 (<)' },
                  { value: 'lte', label: '小于等于 (<=)' },
                  { value: 'truthy', label: '为真 (truthy)' },
                ]}
              />
              {r.operator !== 'is_empty' &&
              r.operator !== 'is_not_empty' &&
              r.operator !== 'truthy' ? (
                <StudioInput
                  placeholder={isZh ? '比较值...' : 'Compare value...'}
                  value={r.rightValue || ''}
                  onChange={(e) => {
                    const next = [...rules];
                    next[idx] = { ...r, rightValue: e.target.value };
                    updateConfig(field.key, next);
                  }}
                />
              ) : null}
            </div>
          ))}
        </div>
      );
    }

    if (field.type === 'start-variables') {
      const vars = Array.isArray(val)
        ? (val as Array<{
            key: string;
            label: string;
            type: 'string' | 'number' | 'boolean' | 'json';
            defaultValue?: string;
            pipelineRef?: string;
          }>)
        : [];
      return (
        <div key={field.key} className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <FieldLabel>{label}</FieldLabel>
            <Button
              size="xs"
              variant="ghost"
              onClick={() =>
                updateConfig(field.key, [
                  ...vars,
                  {
                    key: `var_${vars.length + 1}`,
                    label: `自定义参数 ${vars.length + 1}`,
                    type: 'string',
                    defaultValue: '',
                    pipelineRef: '',
                  },
                ])
              }
            >
              <Plus size={11} />
              <span>{isZh ? '添加参数' : 'Add Var'}</span>
            </Button>
          </div>
          {vars.map((v, idx) => (
            <div
              key={idx}
              className="p-2 rounded-[7px] bg-canvas border border-border-subtle flex flex-col gap-1.5"
            >
              <div className="flex items-center gap-1.5">
                <StudioInput
                  mono
                  placeholder="key"
                  value={v.key}
                  onChange={(e) => {
                    const next = [...vars];
                    next[idx] = { ...v, key: e.target.value };
                    updateConfig(field.key, next);
                  }}
                />
                <button
                  type="button"
                  onClick={() => updateConfig(field.key, vars.filter((_, i) => i !== idx))}
                  className="text-danger p-1 cursor-pointer"
                >
                  <Trash2 size={12} />
                </button>
              </div>
              <StudioInput
                placeholder={isZh ? '默认值' : 'Default value'}
                value={String(v.defaultValue ?? '')}
                onChange={(e) => {
                  const next = [...vars];
                  next[idx] = { ...v, defaultValue: e.target.value };
                  updateConfig(field.key, next);
                }}
              />
              <StudioInput
                mono
                placeholder={isZh ? '跨流水线引用如 {{pipeline.default.script}}' : '{{pipeline.default.script}}'}
                value={v.pipelineRef || ''}
                onChange={(e) => {
                  const next = [...vars];
                  next[idx] = { ...v, pipelineRef: e.target.value };
                  updateConfig(field.key, next);
                }}
              />
            </div>
          ))}
        </div>
      );
    }

    if (field.type === 'end-outputs') {
      const list = Array.isArray(val)
        ? (val as Array<{ key: string; label: string; valueExpr: string }>)
        : [];
      return (
        <div key={field.key} className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <FieldLabel>{label}</FieldLabel>
            <Button
              size="xs"
              variant="ghost"
              onClick={() =>
                updateConfig(field.key, [
                  ...list,
                  { key: `out_${list.length + 1}`, label: '导出变量', valueExpr: '' },
                ])
              }
            >
              <Plus size={11} />
              <span>{isZh ? '添加导出' : 'Add'}</span>
            </Button>
          </div>
          {list.map((m, idx) => (
            <div
              key={idx}
              className="p-2 rounded-[7px] bg-canvas border border-border-subtle flex flex-col gap-1.5"
            >
              <div className="flex items-center gap-1.5">
                <StudioInput
                  mono
                  placeholder="outputKey"
                  value={m.key}
                  onChange={(e) => {
                    const next = [...list];
                    next[idx] = { ...m, key: e.target.value };
                    updateConfig(field.key, next);
                  }}
                />
                <button
                  type="button"
                  onClick={() => updateConfig(field.key, list.filter((_, i) => i !== idx))}
                  className="text-danger p-1 cursor-pointer"
                >
                  <Trash2 size={12} />
                </button>
              </div>
              <StudioInput
                mono
                placeholder="{{nodeId.outputKey}}"
                value={m.valueExpr}
                onChange={(e) => {
                  const next = [...list];
                  next[idx] = { ...m, valueExpr: e.target.value };
                  updateConfig(field.key, next);
                }}
              />
            </div>
          ))}
        </div>
      );
    }

    if (field.type === 'textarea') {
      return (
        <div key={field.key} className="flex flex-col gap-1">
          <FieldLabel>{label}</FieldLabel>
          <textarea
            rows={3}
            value={String(val ?? '')}
            placeholder={field.placeholder}
            onChange={(e) => updateConfig(field.key, e.target.value)}
            className="w-full rounded-[6px] bg-canvas border border-border-strong px-2.5 py-1.5 text-[11.5px] font-mono text-text-primary focus:outline-none focus:border-accent resize-y"
          />
          {field.supportsVariables && availableVariables.length > 0 ? (
            <div className="flex flex-wrap gap-1 mt-0.5">
              {availableVariables.slice(0, 8).map((v) => (
                <button
                  key={v.expr}
                  type="button"
                  onClick={() => updateConfig(field.key, `${String(val ?? '')}${val ? ' ' : ''}${v.expr}`)}
                  className="px-1.5 py-0.5 rounded bg-accent/10 hover:bg-accent/20 text-accent text-[9.5px] font-mono border border-accent/25 cursor-pointer"
                  title={v.label}
                >
                  +{v.expr}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      );
    }

    return (
      <div key={field.key} className="flex flex-col gap-1">
        <FieldLabel>{label}</FieldLabel>
        <StudioInput
          mono={Boolean(field.supportsVariables)}
          value={String(val ?? '')}
          placeholder={field.placeholder}
          onChange={(e) => updateConfig(field.key, e.target.value)}
        />
        {field.supportsVariables && availableVariables.length > 0 ? (
          <div className="flex flex-wrap gap-1 mt-0.5">
            {availableVariables.slice(0, 6).map((v) => (
              <button
                key={v.expr}
                type="button"
                onClick={() => updateConfig(field.key, v.expr)}
                className="px-1.5 py-0.5 rounded bg-accent/10 hover:bg-accent/20 text-accent text-[9.5px] font-mono border border-accent/25 cursor-pointer"
                title={v.label}
              >
                {v.expr}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <aside className="w-[348px] h-full bg-panel border-l border-border-strong flex flex-col shrink-0 overflow-hidden z-20">
      {/* Header */}
      <div className="px-3.5 py-2.5 border-b border-border-subtle flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="w-6 h-6 rounded-[6px] flex items-center justify-center text-white shrink-0"
            style={{ backgroundColor: meta.accentColor }}
          >
            {renderModuleIcon(meta.icon, 13)}
          </span>
          <div className="min-w-0">
            <div className="text-[12.5px] font-semibold text-text-primary truncate">
              {isZh ? meta.title : meta.titleEn}
            </div>
            <div className="text-[10px] font-mono text-text-muted truncate">
              {node.type} · #{node.id}
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded hover:bg-hover text-text-muted hover:text-text-primary cursor-pointer"
        >
          <X size={14} />
        </button>
      </div>

      {/* Waiting Review Banner */}
      {runtimeState?.status === 'waiting_review' ? (
        <div className="mx-3 mt-2.5 p-2.5 rounded-[8px] bg-amber-500/12 border border-amber-500/35 flex flex-col gap-2">
          <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-amber-300">
            <PauseCircle size={14} />
            <span>{isZh ? '已暂停在人工审校断点' : 'Paused at Review Breakpoint'}</span>
          </div>
          <div className="text-[11px] text-amber-200/90 leading-snug">
            {runtimeState.message}
          </div>
          <div className="flex items-center gap-1.5">
            {meta.workbench ? (
              <Button
                size="xs"
                variant="default"
                onClick={() => onOpenWorkbench(node.id, meta.workbench!)}
              >
                <Maximize2 size={11} />
                <span>{isZh ? '展开工作台精调' : 'Open Studio'}</span>
              </Button>
            ) : null}
            <Button size="xs" variant="primary" onClick={onResumeReview}>
              <CheckCircle2 size={11} />
              <span>{isZh ? '确认通过并继续下游' : 'Approve & Resume'}</span>
            </Button>
          </div>
        </div>
      ) : null}

      {/* Quick Execution & Workbench Bar */}
      <div className="px-3.5 py-2 border-b border-border-subtle flex items-center gap-1.5 flex-wrap">
        {!node.parentId ? (
          <>
            <Button
              size="xs"
              variant="default"
              disabled={isPipelineRunning}
              onClick={() => onRunSingleNode(node.id)}
            >
              <Play size={11} />
              <span>{isZh ? '试跑此节点' : 'Run Node'}</span>
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={isPipelineRunning}
              onClick={() => onRunFromNode(node.id)}
            >
              <FastForward size={11} />
              <span>{isZh ? '从此处续跑' : 'Run From Here'}</span>
            </Button>
          </>
        ) : null}
        {meta.workbench ? (
          <Button
            size="xs"
            variant="primary"
            onClick={() => onOpenWorkbench(node.id, meta.workbench!)}
          >
            <Maximize2 size={11} />
            <span>{isZh ? '展开可视化工作台' : 'Open Workbench'}</span>
          </Button>
        ) : null}
      </div>

      {/* Sub-tabs */}
      <div className="px-3.5 pt-2.5 pb-1">
        <SegmentedTabs
          value={tab}
          onValueChange={(v) => setTab(v as 'config' | 'io')}
          items={[
            { value: 'config', label: isZh ? '节点参数与变量' : 'Configuration' },
            { value: 'io', label: isZh ? '运行产出 & I/O' : 'Last Run I/O' },
          ]}
        />
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto px-3.5 py-2.5 flex flex-col gap-3.5">
        {tab === 'config' ? (
          <>
            {/* Node Name & Enable */}
            <div className="flex flex-col gap-2">
              <div className="flex flex-col gap-1">
                <FieldLabel>{isZh ? '节点显示名称' : 'Node Title'}</FieldLabel>
                <StudioInput
                  value={node.label}
                  onChange={(e) => onChangeNode({ ...node, label: e.target.value })}
                />
              </div>
              <div className="flex items-center justify-between text-[11.5px] text-text-secondary">
                <span>{isZh ? '启用此节点' : 'Enabled'}</span>
                <StudioSwitch
                  checked={!node.disabled}
                  onCheckedChange={(checked) => onChangeNode({ ...node, disabled: !checked })}
                />
              </div>
            </div>

            {/* Module-specific Config Fields */}
            {meta.configFields.length > 0 ? (
              <div className="pt-2.5 border-t border-border-subtle flex flex-col gap-2.5">
                <div className="text-[11px] font-semibold text-text-primary uppercase tracking-wider">
                  {isZh ? '模块参数配置' : 'Module Parameters'}
                </div>
                {meta.configFields.map(renderField)}
              </div>
            ) : null}

            {/* Explicit Input Port Variable Bindings */}
            {meta.inputs.length > 0 ? (
              <div className="pt-2.5 border-t border-border-subtle flex flex-col gap-2">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-text-primary uppercase tracking-wider">
                  <Variable size={12} className="text-accent" />
                  <span>{isZh ? '输入端口变量绑定（可选覆写连线）' : 'Input Port Bindings'}</span>
                </div>
                {meta.inputs.map((port) => (
                  <div key={port.key} className="flex flex-col gap-1">
                    <div className="flex items-center justify-between text-[10.5px]">
                      <span className="text-text-secondary font-medium">
                        {isZh ? port.label : port.labelEn}
                      </span>
                      <span className="font-mono text-[9.5px] text-text-muted">{port.type}</span>
                    </div>
                    <StudioInput
                      mono
                      placeholder={`{{upstream.${port.key}}}`}
                      value={node.inputs?.[port.key] || ''}
                      onChange={(e) => updateInputBinding(port.key, e.target.value)}
                    />
                  </div>
                ))}
              </div>
            ) : null}

            {/* Human-in-the-Loop Breakpoint Controls */}
            {!node.parentId ? (
              <div className="pt-2.5 border-t border-border-subtle flex flex-col gap-2">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-400 uppercase tracking-wider">
                  <PauseCircle size={12} />
                  <span>{isZh ? '人工审校断点 (Human-in-the-Loop)' : 'Review Breakpoint'}</span>
                </div>
                <div className="flex items-center justify-between text-[11.5px] text-text-secondary">
                  <span>{isZh ? '执行前暂停（先人工编辑再运行）' : 'Pause before execution'}</span>
                  <StudioSwitch
                    checked={Boolean(node.reviewBreakpoint?.pauseBefore)}
                    onCheckedChange={(checked) =>
                      onChangeNode({
                        ...node,
                        reviewBreakpoint: {
                          ...(node.reviewBreakpoint || {}),
                          pauseBefore: checked,
                        },
                      })
                    }
                  />
                </div>
                <div className="flex items-center justify-between text-[11.5px] text-text-secondary">
                  <span>{isZh ? '执行后暂停（确认产出再走下游）' : 'Pause after execution'}</span>
                  <StudioSwitch
                    checked={Boolean(node.reviewBreakpoint?.pauseAfter)}
                    onCheckedChange={(checked) =>
                      onChangeNode({
                        ...node,
                        reviewBreakpoint: {
                          ...(node.reviewBreakpoint || {}),
                          pauseAfter: checked,
                        },
                      })
                    }
                  />
                </div>
                {(node.reviewBreakpoint?.pauseBefore || node.reviewBreakpoint?.pauseAfter) ? (
                  <StudioInput
                    placeholder={isZh ? '断点提示说明...' : 'Review note...'}
                    value={node.reviewBreakpoint?.note || ''}
                    onChange={(e) =>
                      onChangeNode({
                        ...node,
                        reviewBreakpoint: {
                          ...(node.reviewBreakpoint || {}),
                          note: e.target.value,
                        },
                      })
                    }
                  />
                ) : null}
              </div>
            ) : null}

            {/* Danger Zone */}
            <div className="pt-3 border-t border-border-subtle">
              <Button
                size="xs"
                variant="danger"
                onClick={() => onDeleteNode(node.id)}
                className="w-full"
              >
                <Trash2 size={11} />
                <span>{isZh ? '删除此节点' : 'Delete Node'}</span>
              </Button>
            </div>
          </>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="p-2.5 rounded-[7px] bg-canvas border border-border-subtle text-[11px] flex flex-col gap-1">
              <div className="flex items-center justify-between">
                <span className="text-text-muted">{isZh ? '当前状态' : 'Status'}</span>
                <span
                  className={cn(
                    'font-mono font-semibold',
                    runtimeState?.status === 'succeeded'
                      ? 'text-emerald'
                      : runtimeState?.status === 'failed'
                        ? 'text-danger'
                        : runtimeState?.status === 'waiting_review'
                          ? 'text-amber-400'
                          : 'text-text-primary',
                  )}
                >
                  {runtimeState?.status || 'idle'}
                </span>
              </div>
              {typeof runtimeState?.durationMs === 'number' ? (
                <div className="flex items-center justify-between">
                  <span className="text-text-muted">{isZh ? '耗时' : 'Duration'}</span>
                  <span className="font-mono text-text-primary">
                    {(runtimeState.durationMs / 1000).toFixed(2)}s
                  </span>
                </div>
              ) : null}
              {runtimeState?.error ? (
                <div className="mt-1 p-2 rounded bg-danger/10 text-danger font-mono text-[10.5px] whitespace-pre-wrap">
                  {runtimeState.error}
                </div>
              ) : null}
            </div>

            <div className="flex flex-col gap-1">
              <FieldLabel>{isZh ? '上次运行输入 (Inputs)' : 'Inputs'}</FieldLabel>
              <pre className="p-2.5 rounded-[7px] bg-canvas border border-border-subtle text-[10.5px] font-mono text-text-secondary overflow-x-auto max-h-[200px]">
                {JSON.stringify(runtimeState?.inputs || {}, null, 2)}
              </pre>
            </div>

            <div className="flex flex-col gap-1">
              <FieldLabel>{isZh ? '上次运行产出 (Outputs)' : 'Outputs'}</FieldLabel>
              <pre className="p-2.5 rounded-[7px] bg-canvas border border-border-subtle text-[10.5px] font-mono text-text-secondary overflow-x-auto max-h-[260px]">
                {JSON.stringify(runtimeState?.outputs || {}, null, 2)}
              </pre>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};
