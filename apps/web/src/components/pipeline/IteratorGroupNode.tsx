import React from 'react';
import { Handle, NodeResizer, Position, type NodeProps } from '@xyflow/react';
import { CheckCircle2, Loader2, Play, Plus, Repeat } from 'lucide-react';
import type {
  NodeModuleMetaDto,
  NodeRuntimeStateDto,
  NodeTypeIdDto,
  PipelineNodeDto,
} from '../../api';
import type { UiLang } from '../../i18n';
import { cn } from '../ui';
import { parseSafeConcurrency } from './canvasGuards';

export interface IteratorGroupNodeData extends Record<string, unknown> {
  node: PipelineNodeDto;
  meta: NodeModuleMetaDto;
  runtimeState?: NodeRuntimeStateDto;
  lang: UiLang;
  isPipelineRunning: boolean;
  onRunSingleNode: (nodeId: string) => void;
  onAddChildNode: (parentId: string, childType: NodeTypeIdDto) => void;
}

export const IteratorGroupNode: React.FC<NodeProps> = ({ data, selected }) => {
  const typed = data as unknown as IteratorGroupNodeData;
  const { node, runtimeState, lang, isPipelineRunning, onRunSingleNode, onAddChildNode } = typed;
  const isZh = lang === 'zh-CN';
  const status = runtimeState?.status || 'idle';
  const stats = runtimeState?.iterationStats;
  const concurrency = parseSafeConcurrency(node.config?.concurrency, 2);

  return (
    <div
      className={cn(
        'w-full h-full min-w-[340px] min-h-[200px] rounded-[14px] border-2 border-dashed transition-colors relative flex flex-col',
        status === 'running'
          ? 'border-cyan-400 bg-cyan-500/[0.06]'
          : status === 'succeeded'
            ? 'border-emerald/70 bg-emerald/[0.04]'
            : status === 'failed'
              ? 'border-danger bg-danger/[0.05]'
              : selected
                ? 'border-cyan-400 bg-cyan-500/[0.04]'
                : 'border-cyan-500/45 bg-panel/35',
      )}
    >
      <NodeResizer
        isVisible={selected}
        minWidth={340}
        minHeight={200}
        lineClassName="border-cyan-400"
        handleClassName="w-2.5 h-2.5 bg-cyan-400 border border-panel rounded-sm"
      />

      <Handle type="target" position={Position.Left} id="items" style={{ left: -6, top: '50%' }} />
      <Handle type="source" position={Position.Right} id="assets" style={{ right: -6, top: '50%' }} />

      {/* Sub-flow Container Header */}
      <div className="px-3 py-2 border-b border-cyan-500/25 bg-panel/85 rounded-t-[12px] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="w-6 h-6 rounded-[6px] bg-cyan-500 text-white flex items-center justify-center shrink-0">
            <Repeat size={13} />
          </span>
          <div className="min-w-0">
            <div className="text-[12px] font-semibold text-text-primary truncate flex items-center gap-1.5">
              <span>{node.label || 'Iterator'}</span>
              {status === 'running' ? (
                <Loader2 size={12} className="text-cyan-400 animate-spin shrink-0" />
              ) : status === 'succeeded' ? (
                <CheckCircle2 size={12} className="text-emerald shrink-0" />
              ) : null}
            </div>
            <div className="text-[10px] font-mono text-cyan-300/90 flex items-center gap-2">
              <span>{'Sub-flow: {{item}} / {{index}}'}</span>
              <span>· ×{concurrency}</span>
              {stats ? (
                <span className="text-emerald">
                  · {stats.completed}/{stats.total}
                </span>
              ) : null}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            disabled={isPipelineRunning}
            onClick={(e) => {
              e.stopPropagation();
              onRunSingleNode(node.id);
            }}
            className="nodrag inline-flex items-center gap-1 px-1.5 py-1 rounded text-[10px] bg-hover hover:bg-elevated text-text-secondary hover:text-text-primary cursor-pointer"
            title={isZh ? '试跑当前遍历容器' : 'Test Iterator'}
          >
            <Play size={10} />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onAddChildNode(node.id, 'media.ai-image');
            }}
            className="nodrag inline-flex items-center gap-1 px-2 py-1 rounded text-[10px] font-medium bg-cyan-500/15 text-cyan-300 hover:bg-cyan-500/25 border border-cyan-500/30 cursor-pointer"
            title={isZh ? '向容器内添加 AI 生图子节点' : 'Add AI Image child'}
          >
            <Plus size={10} />
            <span>{isZh ? '生图' : '+Image'}</span>
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onAddChildNode(node.id, 'media.ai-video');
            }}
            className="nodrag inline-flex items-center gap-1 px-2 py-1 rounded text-[10px] font-medium bg-purple-500/15 text-purple-300 hover:bg-purple-500/25 border border-purple-500/30 cursor-pointer"
            title={isZh ? '向容器内添加 AI 生视频子节点' : 'Add AI Video child'}
          >
            <Plus size={10} />
            <span>{isZh ? '生视频' : '+Video'}</span>
          </button>
        </div>
      </div>

      {/* Inner Drop Hint */}
      <div className="flex-1 p-3 pointer-events-none flex items-end justify-end">
        <span className="text-[10px] font-mono text-text-muted/60">
          {isZh ? '容器内子节点自动按项并发执行' : 'Child nodes run per item inside container'}
        </span>
      </div>
    </div>
  );
};
