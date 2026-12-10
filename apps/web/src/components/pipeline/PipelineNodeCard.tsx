import React from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import {
  AlertCircle,
  CheckCircle2,
  FastForward,
  Loader2,
  Maximize2,
  PauseCircle,
  Play,
  SkipForward,
} from 'lucide-react';
import type {
  NodeModuleMetaDto,
  NodeRuntimeStateDto,
  PipelineNodeDto,
  WorkbenchKindDto,
} from '../../api';
import type { UiLang } from '../../i18n';
import { cn } from '../ui';
import { renderModuleIcon } from './nodeIcons';

export interface PipelineCanvasNodeData extends Record<string, unknown> {
  node: PipelineNodeDto;
  meta: NodeModuleMetaDto;
  runtimeState?: NodeRuntimeStateDto;
  lang: UiLang;
  isPipelineRunning: boolean;
  onRunSingleNode: (nodeId: string) => void;
  onRunFromNode: (nodeId: string) => void;
  onOpenWorkbench: (nodeId: string, kind: WorkbenchKindDto) => void;
  onResumeReview: () => void;
}

export const PipelineNodeCard: React.FC<NodeProps> = ({ data, selected }) => {
  const typed = data as unknown as PipelineCanvasNodeData;
  const {
    node,
    meta,
    runtimeState,
    lang,
    isPipelineRunning,
    onRunSingleNode,
    onRunFromNode,
    onOpenWorkbench,
    onResumeReview,
  } = typed;
  const isZh = lang === 'zh-CN';
  const status = runtimeState?.status || 'idle';
  const hasBreakpoint = Boolean(
    node.reviewBreakpoint?.pauseBefore || node.reviewBreakpoint?.pauseAfter,
  );
  const isCondition = node.type === 'control.condition';
  const isStart = node.type === 'control.start';
  const isEnd = node.type === 'control.end';

  const statusBorder =
    status === 'running'
      ? 'border-accent ring-2 ring-accent/35'
      : status === 'waiting_review'
        ? 'border-amber-400 ring-2 ring-amber-400/35'
        : status === 'succeeded'
          ? 'border-emerald/70'
          : status === 'failed'
            ? 'border-danger ring-2 ring-danger/30'
            : selected
              ? 'border-accent'
              : 'border-border-strong';

  const durationText =
    typeof runtimeState?.durationMs === 'number'
      ? `${(runtimeState.durationMs / 1000).toFixed(1)}s`
      : null;

  return (
    <div
      className={cn(
        'w-[264px] rounded-[11px] bg-panel border transition-all duration-150 shadow-studio-md select-none overflow-visible relative',
        statusBorder,
        node.disabled && 'opacity-50 grayscale',
      )}
    >
      {/* Top Colored Accent Strip */}
      <div
        className="h-[3px] w-full rounded-t-[10px]"
        style={{ backgroundColor: meta.accentColor }}
      />

      {/* Input Handle(s) */}
      {!isStart ? (
        <Handle
          type="target"
          position={Position.Left}
          id={meta.inputs[0]?.key || 'in'}
          style={{ left: -5, top: '50%' }}
        />
      ) : null}

      {/* Card Header */}
      <div className="px-3 pt-2.5 pb-2 flex items-start gap-2.5">
        <div
          className="w-7 h-7 rounded-[7px] flex items-center justify-center shrink-0 text-white shadow-sm"
          style={{ backgroundColor: meta.accentColor }}
        >
          {renderModuleIcon(meta.icon, 14)}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[12.5px] font-semibold text-text-primary truncate leading-tight">
              {node.label || (isZh ? meta.title : meta.titleEn)}
            </span>
            <span className="shrink-0 flex items-center">
              {status === 'running' ? (
                <Loader2 size={13} className="text-accent animate-spin" />
              ) : status === 'waiting_review' ? (
                <PauseCircle size={13} className="text-amber-400" />
              ) : status === 'succeeded' ? (
                <CheckCircle2 size={13} className="text-emerald" />
              ) : status === 'failed' ? (
                <AlertCircle size={13} className="text-danger" />
              ) : status === 'skipped' ? (
                <SkipForward size={13} className="text-text-muted" />
              ) : null}
            </span>
          </div>

          <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-text-muted font-mono">
            <span className="truncate">{isZh ? meta.title : meta.titleEn}</span>
            {durationText ? <span className="text-emerald shrink-0">· {durationText}</span> : null}
          </div>
        </div>
      </div>

      {/* Breakpoint / Review Alert Strip */}
      {hasBreakpoint ? (
        <div className="mx-3 mb-1.5 px-2 py-1 rounded-[6px] bg-amber-500/12 border border-amber-500/30 flex items-center justify-between gap-1.5 text-[10px] text-amber-300">
          <span className="flex items-center gap-1 truncate">
            <PauseCircle size={11} className="shrink-0" />
            <span className="truncate">
              {node.reviewBreakpoint?.pauseBefore && node.reviewBreakpoint?.pauseAfter
                ? isZh
                  ? '前后审校断点'
                  : 'Pre & Post Review'
                : node.reviewBreakpoint?.pauseBefore
                  ? isZh
                    ? '执行前人工审校'
                    : 'Pause Before'
                  : isZh
                    ? '执行后人工审校'
                    : 'Pause After'}
            </span>
          </span>
          {status === 'waiting_review' ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onResumeReview();
              }}
              className="nodrag px-1.5 py-0.5 rounded bg-amber-500 text-black font-semibold text-[9.5px] hover:bg-amber-400 cursor-pointer shrink-0"
            >
              {isZh ? '继续' : 'Resume'}
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Running Progress Bar */}
      {status === 'running' ? (
        <div className="px-3 pb-2">
          <div className="h-1 w-full rounded-full bg-hover overflow-hidden">
            <div
              className="h-full bg-accent transition-all duration-200"
              style={{ width: `${Math.max(8, Math.round((runtimeState?.progress ?? 0.25) * 100))}%` }}
            />
          </div>
        </div>
      ) : null}

      {/* Runtime Summary / Error Message */}
      {runtimeState?.message || runtimeState?.error ? (
        <div
          className={cn(
            'mx-3 mb-2 px-2 py-1 rounded-[6px] text-[10.5px] leading-snug line-clamp-2 border',
            status === 'failed'
              ? 'bg-danger/10 border-danger/30 text-danger'
              : status === 'waiting_review'
                ? 'bg-amber-500/10 border-amber-500/25 text-amber-200'
                : 'bg-canvas/70 border-border-subtle text-text-secondary',
          )}
        >
          {runtimeState.error || runtimeState.message}
        </div>
      ) : null}

      {/* Compact Quick Action Footer */}
      <div className="px-2.5 py-1.5 border-t border-border-subtle bg-canvas/45 rounded-b-[10px] flex items-center justify-between gap-1">
        <div className="flex items-center gap-1">
          {!node.parentId ? (
            <>
              <button
                type="button"
                disabled={isPipelineRunning}
                title={isZh ? '仅试跑当前节点（复用上游缓存）' : 'Run this node only'}
                onClick={(e) => {
                  e.stopPropagation();
                  onRunSingleNode(node.id);
                }}
                className="nodrag inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium text-text-secondary hover:text-text-primary hover:bg-hover disabled:opacity-40 cursor-pointer"
              >
                <Play size={10} />
                <span>{isZh ? '试跑' : 'Test'}</span>
              </button>
              <button
                type="button"
                disabled={isPipelineRunning}
                title={isZh ? '从当前节点向下游续跑' : 'Run from this node'}
                onClick={(e) => {
                  e.stopPropagation();
                  onRunFromNode(node.id);
                }}
                className="nodrag inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium text-text-secondary hover:text-text-primary hover:bg-hover disabled:opacity-40 cursor-pointer"
              >
                <FastForward size={10} />
                <span>{isZh ? '续跑' : 'From'}</span>
              </button>
            </>
          ) : (
            <span className="text-[9.5px] font-mono text-cyan-400 px-1">
              {'{{item}}'}
            </span>
          )}
        </div>

        {meta.workbench ? (
          <button
            type="button"
            title={isZh ? '展开专属可视化精剪工作台' : 'Open interactive visual workbench'}
            onClick={(e) => {
              e.stopPropagation();
              onOpenWorkbench(node.id, meta.workbench!);
            }}
            className="nodrag inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-accent/15 text-accent hover:bg-accent/25 border border-accent/30 cursor-pointer"
          >
            <Maximize2 size={10} />
            <span>{isZh ? '工作台' : 'Studio'}</span>
          </button>
        ) : (
          <span className="text-[9.5px] font-mono text-text-muted px-1">#{node.id}</span>
        )}
      </div>

      {/* Output Handle(s) */}
      {isCondition ? (
        <>
          <div className="absolute -right-[5px] top-[34%] flex items-center">
            <span className="mr-2 text-[9px] font-mono font-bold text-emerald bg-panel/90 px-1 rounded border border-emerald/40 pointer-events-none">
              IF
            </span>
            <Handle
              type="source"
              position={Position.Right}
              id="true"
              style={{ position: 'static', transform: 'none', background: '#10b981' }}
            />
          </div>
          <div className="absolute -right-[5px] top-[68%] flex items-center">
            <span className="mr-2 text-[9px] font-mono font-bold text-amber-400 bg-panel/90 px-1 rounded border border-amber-400/40 pointer-events-none">
              ELSE
            </span>
            <Handle
              type="source"
              position={Position.Right}
              id="false"
              style={{ position: 'static', transform: 'none', background: '#f59e0b' }}
            />
          </div>
        </>
      ) : !isEnd ? (
        <Handle
          type="source"
          position={Position.Right}
          id={meta.outputs[0]?.key || 'out'}
          style={{ right: -5, top: '50%' }}
        />
      ) : null}
    </div>
  );
};
