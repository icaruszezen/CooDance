import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  addEdge,
  type Connection,
  type Edge,
  type Node,
  type OnEdgesChange,
  type OnNodesChange,
} from '@xyflow/react';
import {
  AlertTriangle,
  BookmarkPlus,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  History,
  LayoutGrid,
  Loader2,
  PauseCircle,
  Play,
  Plus,
  Save,
  Square,
  Terminal,
  X,
} from 'lucide-react';
import {
  type GraphValidationResultDto,
  type ModuleCategoryMetaDto,
  type NodeModuleMetaDto,
  type NodeTypeIdDto,
  type PipelineEdgeDto,
  type PipelineGraphDto,
  type PipelineNodeDto,
  type PipelineRunEventDto,
  type PipelineRunRecordDto,
  type PipelineStateDto,
  type PipelineSummaryDto,
  type WorkbenchKindDto,
  apiRequest,
} from '../../api';
import type { UiLang } from '../../i18n';
import { Button, StudioDialog, StudioInput, cn } from '../ui';
import { PipelineNodeCard, type PipelineCanvasNodeData } from './PipelineNodeCard';
import { IteratorGroupNode, type IteratorGroupNodeData } from './IteratorGroupNode';
import { NodeInspectorDrawer } from './NodeInspectorDrawer';
import { renderModuleIcon } from './nodeIcons';
import {
  ensureGraphPersistedIfDirty,
  resolveNewCanvasEdge,
  validateCanvasConnection,
} from './canvasGuards';

const NODE_TYPES = {
  coodanceNode: PipelineNodeCard,
  coodanceIterator: IteratorGroupNode,
};

interface PipelineCanvasViewProps {
  lang: UiLang;
  projectSlug: string;
  pipelineId: string;
  graph: PipelineGraphDto;
  state: PipelineStateDto;
  runs: PipelineRunRecordDto[];
  validation: GraphValidationResultDto | null;
  categories: ModuleCategoryMetaDto[];
  modules: NodeModuleMetaDto[];
  siblingPipelines: PipelineSummaryDto[];
  liveEvents: PipelineRunEventDto[];
  onGraphSaved: (nextGraph: PipelineGraphDto, validation: GraphValidationResultDto) => void;
  onRefresh: () => Promise<void>;
  onTemplatesChanged: () => Promise<void>;
  onOpenWorkbench: (nodeId: string, kind: WorkbenchKindDto, nodeLabel: string) => void;
  onNotify: (msg: string, level?: 'info' | 'success' | 'error') => void;
}

function autoLayoutGraph(graph: PipelineGraphDto): PipelineGraphDto {
  const topNodes = graph.nodes.filter((n) => !n.parentId);
  const inDeg = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const n of topNodes) {
    inDeg.set(n.id, 0);
    adj.set(n.id, []);
  }
  for (const e of graph.edges) {
    if (inDeg.has(e.source) && inDeg.has(e.target)) {
      adj.get(e.source)!.push(e.target);
      inDeg.set(e.target, (inDeg.get(e.target) || 0) + 1);
    }
  }

  const level = new Map<string, number>();
  const queue: string[] = [];
  for (const [id, deg] of inDeg.entries()) {
    if (deg === 0) {
      queue.push(id);
      level.set(id, 0);
    }
  }
  while (queue.length > 0) {
    const u = queue.shift()!;
    const lv = level.get(u) || 0;
    for (const v of adj.get(u) || []) {
      level.set(v, Math.max(level.get(v) || 0, lv + 1));
      const d = (inDeg.get(v) || 1) - 1;
      inDeg.set(v, d);
      if (d === 0) queue.push(v);
    }
  }

  const buckets = new Map<number, PipelineNodeDto[]>();
  for (const n of topNodes) {
    const lv = level.get(n.id) ?? 0;
    if (!buckets.has(lv)) buckets.set(lv, []);
    buckets.get(lv)!.push(n);
  }

  const nextPos = new Map<string, { x: number; y: number }>();
  for (const [lv, list] of buckets.entries()) {
    list.forEach((n, idx) => {
      nextPos.set(n.id, {
        x: 40 + lv * 360,
        y: 60 + idx * 210,
      });
    });
  }

  return {
    ...graph,
    nodes: graph.nodes.map((n) =>
      n.parentId ? n : { ...n, position: nextPos.get(n.id) || n.position },
    ),
  };
}

const PipelineCanvasInner: React.FC<PipelineCanvasViewProps> = ({
  lang,
  projectSlug,
  pipelineId,
  graph,
  state,
  runs,
  validation,
  categories,
  modules,
  siblingPipelines,
  liveEvents,
  onGraphSaved,
  onRefresh,
  onTemplatesChanged,
  onOpenWorkbench,
  onNotify,
}) => {
  const isZh = lang === 'zh-CN';
  const [draftGraph, setDraftGraph] = useState<PipelineGraphDto>(graph);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeIds, setSelectedEdgeIds] = useState<string[]>([]);
  const [paletteOpen, setPaletteOpen] = useState(true);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [consoleTab, setConsoleTab] = useState<'logs' | 'history'>('logs');
  const [showSaveTemplate, setShowSaveTemplate] = useState(false);
  const [tplName, setTplName] = useState('');
  const [tplDesc, setTplDesc] = useState('');
  const [tplTags, setTplTags] = useState('自定义');

  useEffect(() => {
    setDraftGraph(graph);
    setDirty(false);
    setSelectedNodeId((prev) =>
      prev && graph.nodes.some((n) => n.id === prev) ? prev : null,
    );
    setSelectedEdgeIds((prev) => prev.filter((id) => graph.edges.some((e) => e.id === id)));
  }, [projectSlug, pipelineId, graph.updatedAt]);

  const catalogByType = useMemo(() => {
    const map: Record<string, NodeModuleMetaDto> = {};
    for (const m of modules) map[m.type] = m;
    return map;
  }, [modules]);

  const isRunning = state.status === 'running' || state.status === 'queued';
  const isWaitingReview = state.status === 'waiting_review' && Boolean(state.pausedNodeId);

  const persistGraph = useCallback(
    async (targetGraph: PipelineGraphDto, silent = false) => {
      setSaving(true);
      try {
        const res = await apiRequest<{
          graph: PipelineGraphDto;
          validation: GraphValidationResultDto;
        }>(
          `/api/projects/${encodeURIComponent(projectSlug)}/pipelines/${encodeURIComponent(pipelineId)}`,
          {
            method: 'PUT',
            body: JSON.stringify(targetGraph),
          },
        );
        setDraftGraph(res.graph);
        setDirty(false);
        onGraphSaved(res.graph, res.validation);
        if (!silent) {
          onNotify(isZh ? '✔ 流水线画布已保存' : '✔ Pipeline graph saved', 'success');
        }
        return res.graph;
      } catch (err) {
        onNotify(err instanceof Error ? err.message : String(err), 'error');
        return null;
      } finally {
        setSaving(false);
      }
    },
    [projectSlug, pipelineId, onGraphSaved, onNotify, isZh],
  );

  // Ctrl+S / Cmd+S to save pipeline graph
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        if (dirty) {
          e.preventDefault();
          void persistGraph(draftGraph);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dirty, draftGraph, persistGraph]);

  const triggerRun = useCallback(
    async (mode: 'full' | 'single-node' | 'from-node', targetNodeId?: string) => {
      if (!(await ensureGraphPersistedIfDirty(dirty, () => persistGraph(draftGraph, true)))) {
        return;
      }
      setConsoleOpen(true);
      setConsoleTab('logs');
      try {
        await apiRequest<{ runId: string }>(
          `/api/projects/${encodeURIComponent(projectSlug)}/pipelines/${encodeURIComponent(pipelineId)}/run`,
          {
            method: 'POST',
            body: JSON.stringify({ mode, targetNodeId }),
          },
        );
        onNotify(
          isZh
            ? mode === 'full'
              ? '已启动全流程异步执行'
              : mode === 'single-node'
                ? `已启动单节点试跑 (${targetNodeId})`
                : `已从节点 ${targetNodeId} 开始续跑`
            : `Started pipeline run (${mode})`,
          'info',
        );
      } catch (err) {
        onNotify(err instanceof Error ? err.message : String(err), 'error');
      }
    },
    [dirty, draftGraph, persistGraph, projectSlug, pipelineId, onNotify, isZh],
  );

  const handleResumeReview = useCallback(async () => {
    const runId = state.activeRunId || state.lastRunId;
    if (!runId) return;
    if (!(await ensureGraphPersistedIfDirty(dirty, () => persistGraph(draftGraph, true)))) {
      return;
    }
    try {
      await apiRequest(
        `/api/projects/${encodeURIComponent(projectSlug)}/pipelines/${encodeURIComponent(pipelineId)}/runs/${encodeURIComponent(runId)}/resume`,
        { method: 'POST' },
      );
      onNotify(isZh ? '✔ 审校通过，继续执行下游节点' : '✔ Resumed downstream pipeline', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), 'error');
    }
  }, [state.activeRunId, state.lastRunId, dirty, draftGraph, persistGraph, projectSlug, pipelineId, onNotify, isZh]);

  const handleCancelRun = useCallback(async () => {
    const runId = state.activeRunId || state.lastRunId;
    if (!runId) return;
    try {
      await apiRequest(
        `/api/projects/${encodeURIComponent(projectSlug)}/pipelines/${encodeURIComponent(pipelineId)}/runs/${encodeURIComponent(runId)}/cancel`,
        { method: 'POST' },
      );
      await onRefresh();
      onNotify(isZh ? '已发送取消运行信号' : 'Cancelled pipeline run', 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), 'error');
    }
  }, [state.activeRunId, state.lastRunId, projectSlug, pipelineId, onRefresh, onNotify, isZh]);

  const addNodeToCanvas = useCallback(
    (type: NodeTypeIdDto, parentId?: string) => {
      const meta = catalogByType[type];
      if (!meta) return;
      const basePrefix = type.split('.')[1]?.replace(/-/g, '_') || 'node';
      let idx = 1;
      let newId = `${basePrefix}_${idx}`;
      while (draftGraph.nodes.some((n) => n.id === newId)) {
        idx++;
        newId = `${basePrefix}_${idx}`;
      }

      const existingCount = draftGraph.nodes.filter((n) => (n.parentId || '') === (parentId || '')).length;
      const position = parentId
        ? { x: 28 + (existingCount % 2) * 280, y: 74 + Math.floor(existingCount / 2) * 140 }
        : { x: 180 + (existingCount % 4) * 310, y: 120 + Math.floor(existingCount / 4) * 190 };

      const newNode: PipelineNodeDto = {
        id: newId,
        type,
        label: isZh ? meta.title : meta.titleEn,
        position,
        ...(meta.isContainer ? { size: { width: 420, height: 240 } } : {}),
        ...(parentId ? { parentId } : {}),
        config: JSON.parse(JSON.stringify(meta.defaultConfig || {})),
      };

      setDraftGraph((prev) => ({
        ...prev,
        nodes: [...prev.nodes, newNode],
      }));
      setSelectedNodeId(newId);
      setDirty(true);
    },
    [catalogByType, draftGraph.nodes, isZh],
  );

  // Convert PipelineGraphDto -> React Flow Nodes (parents MUST precede children)
  const rfNodes = useMemo<Node[]>(() => {
    const ordered = [
      ...draftGraph.nodes.filter((n) => !n.parentId),
      ...draftGraph.nodes.filter((n) => Boolean(n.parentId)),
    ];

    return ordered
      .map((n): Node | null => {
        const meta = catalogByType[n.type];
        if (!meta) return null;
        const runtimeState = state.nodeStates?.[n.id];

        if (meta.isContainer) {
          const data: IteratorGroupNodeData = {
            node: n,
            meta,
            runtimeState,
            lang,
            isPipelineRunning: isRunning,
            onRunSingleNode: (id) => void triggerRun('single-node', id),
            onAddChildNode: (pid, childType) => addNodeToCanvas(childType, pid),
          };
          return {
            id: n.id,
            type: 'coodanceIterator',
            position: n.position,
            selected: n.id === selectedNodeId,
            style: {
              width: n.size?.width || 400,
              height: n.size?.height || 230,
            },
            data,
          };
        }

        const data: PipelineCanvasNodeData = {
          node: n,
          meta,
          runtimeState,
          lang,
          isPipelineRunning: isRunning,
          onRunSingleNode: (id) => void triggerRun('single-node', id),
          onRunFromNode: (id) => void triggerRun('from-node', id),
          onOpenWorkbench: (id, kind) => onOpenWorkbench(id, kind, n.label || meta.title),
          onResumeReview: () => void handleResumeReview(),
        };

        return {
          id: n.id,
          type: 'coodanceNode',
          position: n.position,
          parentId: n.parentId,
          extent: n.parentId ? 'parent' : undefined,
          selected: n.id === selectedNodeId,
          data,
        };
      })
      .filter((x): x is Node => Boolean(x));
  }, [
    draftGraph.nodes,
    catalogByType,
    state.nodeStates,
    lang,
    isRunning,
    selectedNodeId,
    triggerRun,
    addNodeToCanvas,
    onOpenWorkbench,
    handleResumeReview,
  ]);

  const rfEdges = useMemo<Edge[]>(() => {
    const nodeById = new Map(draftGraph.nodes.map((n) => [n.id, n]));
    const getRenderedSourceHandles = (nodeId: string): string[] => {
      const node = nodeById.get(nodeId);
      if (!node) return [];
      const meta = catalogByType[node.type];
      if (!meta) return [];
      if (node.type === 'control.condition') return ['true', 'false'];
      if (meta.isContainer) return ['assets'];
      if (node.type === 'control.end') return [];
      return [meta.outputs[0]?.key || 'out'];
    };
    const getRenderedTargetHandles = (nodeId: string): string[] => {
      const node = nodeById.get(nodeId);
      if (!node) return [];
      const meta = catalogByType[node.type];
      if (!meta) return [];
      if (meta.isContainer) return ['items'];
      if (node.type === 'control.start') return [];
      return [meta.inputs[0]?.key || 'in'];
    };

    const selectedEdgeSet = new Set(selectedEdgeIds);
    return draftGraph.edges.map((e) => {
      const srcStatus = state.nodeStates?.[e.source]?.status;
      const dstStatus = state.nodeStates?.[e.target]?.status;
      const activeFlow = srcStatus === 'running' || dstStatus === 'running';
      const succeededFlow = srcStatus === 'succeeded';
      const isSelected = selectedEdgeSet.has(e.id);

      const srcHandles = getRenderedSourceHandles(e.source);
      const dstHandles = getRenderedTargetHandles(e.target);
      const effectiveSourceHandle =
        e.sourceHandle && srcHandles.includes(e.sourceHandle)
          ? e.sourceHandle
          : srcHandles[0];
      const effectiveTargetHandle =
        e.targetHandle && dstHandles.includes(e.targetHandle)
          ? e.targetHandle
          : dstHandles[0];
      const strokeColor = isSelected || activeFlow ? '#d99b26' : succeededFlow ? '#10b981' : '#6b7280';

      return {
        id: e.id,
        source: e.source,
        sourceHandle: effectiveSourceHandle,
        target: e.target,
        targetHandle: effectiveTargetHandle,
        selected: isSelected,
        label: e.label,
        type: 'smoothstep',
        animated: activeFlow,
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: strokeColor,
        },
        style: {
          stroke: strokeColor,
          strokeWidth: isSelected ? 2.8 : activeFlow ? 2.5 : 1.8,
        },
      };
    });
  }, [draftGraph.edges, draftGraph.nodes, catalogByType, state.nodeStates, selectedEdgeIds]);

  const onNodesChange = useCallback<OnNodesChange>(
    (changes) => {
      const selectChanges = changes.getByType('select');
      if (selectChanges.length > 0) {
        const lastSelected = [...selectChanges].reverse().find((c) => c.selected);
        if (lastSelected) {
          setSelectedNodeId(lastSelected.id);
          setSelectedEdgeIds([]);
        } else if (selectedNodeId && selectChanges.some((c) => c.id === selectedNodeId && !c.selected)) {
          setSelectedNodeId(null);
        }
      }

      const updatedRf = changes.applyTo(rfNodes);
      const byId = new Map<string, Node>(updatedRf.map((n) => [n.id, n]));
      const resizedNodeIds = new Set(
        changes
          .getByType('dimensions')
          .filter((c) => c.resizing !== undefined)
          .map((c) => c.id),
      );

      // Use explicit 'remove' changes instead of missing-from-rfNodes so unmounted/unloaded-catalog nodes are never wiped
      const removedIds = new Set<string>(changes.getByType('remove').map((c) => c.id));
      // Cascade-remove child nodes when their parent Iterator container is removed via keyboard
      for (const orig of draftGraph.nodes) {
        if (orig.parentId && removedIds.has(orig.parentId)) {
          removedIds.add(orig.id);
        }
      }

      let mutated = removedIds.size > 0;
      const nextNodes: PipelineNodeDto[] = [];
      for (const orig of draftGraph.nodes) {
        if (removedIds.has(orig.id)) continue;
        const curr = byId.get(orig.id);
        if (!curr) {
          nextNodes.push(orig);
          continue;
        }
        const posChanged =
          Math.round(curr.position.x) !== Math.round(orig.position.x) ||
          Math.round(curr.position.y) !== Math.round(orig.position.y);

        // Only update Iterator container size on explicit NodeResizer resize events
        // (avoids marking graph dirty on initial React Flow DOM measurement)
        const wasResized = resizedNodeIds.has(orig.id);
        const styleW = typeof curr.style?.width === 'number' ? curr.style.width : undefined;
        const styleH = typeof curr.style?.height === 'number' ? curr.style.height : undefined;
        const nextW = wasResized ? curr.measured?.width || styleW : styleW;
        const nextH = wasResized ? curr.measured?.height || styleH : styleH;
        const sizeChanged =
          wasResized &&
          orig.type === 'control.iterator' &&
          Boolean(nextW) &&
          Boolean(nextH) &&
          (Math.round(nextW!) !== Math.round(orig.size?.width || 0) ||
            Math.round(nextH!) !== Math.round(orig.size?.height || 0));

        if (posChanged || sizeChanged) {
          mutated = true;
          nextNodes.push({
            ...orig,
            position: { x: Math.round(curr.position.x), y: Math.round(curr.position.y) },
            ...(sizeChanged && nextW && nextH
              ? { size: { width: Math.round(nextW), height: Math.round(nextH) } }
              : {}),
          });
        } else {
          nextNodes.push(orig);
        }
      }

      if (mutated) {
        setDraftGraph((prev) => ({
          ...prev,
          nodes: nextNodes,
          edges:
            removedIds.size > 0
              ? prev.edges.filter((e) => !removedIds.has(e.source) && !removedIds.has(e.target))
              : prev.edges,
        }));
        if (selectedNodeId && removedIds.has(selectedNodeId)) {
          setSelectedNodeId(null);
        }
        setDirty(true);
      }
    },
    [rfNodes, draftGraph.nodes, selectedNodeId],
  );

  const onEdgesChange = useCallback<OnEdgesChange>((changes) => {
    const selectChanges = changes.getByType('select');
    if (selectChanges.length > 0) {
      setSelectedEdgeIds((prev) => {
        const next = new Set(prev);
        for (const c of selectChanges) {
          if (c.selected) next.add(c.id);
          else next.delete(c.id);
        }
        return Array.from(next);
      });
      if (selectChanges.some((c) => c.selected)) {
        setSelectedNodeId(null);
      }
    }

    const removedEdgeIds = new Set(changes.getByType('remove').map((c) => c.id));
    if (removedEdgeIds.size > 0) {
      setDraftGraph((prev) => ({
        ...prev,
        edges: prev.edges.filter((e) => !removedEdgeIds.has(e.id)),
      }));
      setSelectedEdgeIds((prev) => prev.filter((id) => !removedEdgeIds.has(id)));
      setDirty(true);
    }
  }, []);

  const onConnect = useCallback(
    (connection: Connection) => {
      const check = validateCanvasConnection(draftGraph.nodes, connection.source, connection.target);
      if (!check.ok) {
        if (check.reason === 'self-loop') {
          onNotify(
            isZh ? '不支持将节点连接到自身' : 'Self-loop connections are not allowed',
            'error',
          );
        } else if (check.reason === 'cross-subflow') {
          onNotify(
            isZh
              ? '不支持跨越 Iterator 容器边界连线，请将连线接到 Iterator 容器本身'
              : 'Cannot connect across Iterator container boundary; connect to the Iterator container instead',
            'error',
          );
        }
        return;
      }
      const previewEdge = resolveNewCanvasEdge(
        draftGraph.nodes,
        draftGraph.edges,
        catalogByType,
        connection,
      );
      if (!previewEdge) {
        return;
      }
      setDraftGraph((prev) => {
        const candidateEdge = resolveNewCanvasEdge(
          prev.nodes,
          prev.edges,
          catalogByType,
          connection,
        );
        if (!candidateEdge) {
          return prev;
        }
        const newEdgeId = `e-${candidateEdge.source}-${candidateEdge.target}-${Date.now().toString(36)}`;
        const nextEdge: PipelineEdgeDto = {
          id: newEdgeId,
          ...candidateEdge,
        };
        return {
          ...prev,
          edges: addEdge(nextEdge as unknown as Edge, prev.edges as unknown as Edge[]).map((e) => ({
            id: e.id,
            source: e.source,
            sourceHandle: e.sourceHandle || undefined,
            target: e.target,
            targetHandle: e.targetHandle || undefined,
            label: typeof e.label === 'string' ? e.label : undefined,
          })),
        };
      });
      setDirty(true);
    },
    [catalogByType, draftGraph.edges, draftGraph.nodes, isZh, onNotify],
  );

  const handleSaveAsTemplate = async () => {
    if (!tplName.trim()) return;
    if (!(await ensureGraphPersistedIfDirty(dirty, () => persistGraph(draftGraph, true)))) {
      return;
    }
    try {
      await apiRequest('/api/templates', {
        method: 'POST',
        body: JSON.stringify({
          name: tplName.trim(),
          description: tplDesc.trim(),
          tags: tplTags
            .split(/[,，]+/)
            .map((s) => s.trim())
            .filter(Boolean),
          projectSlug,
          pipelineId,
        }),
      });
      await onTemplatesChanged();
      setShowSaveTemplate(false);
      setTplName('');
      setTplDesc('');
      onNotify(isZh ? '✔ 已保存到全局模板库 (~/.coodance/templates/)' : '✔ Saved to custom template gallery', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleExportDsl = async () => {
    if (!(await ensureGraphPersistedIfDirty(dirty, () => persistGraph(draftGraph, true)))) {
      return;
    }
    try {
      const res = await apiRequest<{ dsl: unknown }>(
        `/api/projects/${encodeURIComponent(projectSlug)}/pipelines/${encodeURIComponent(pipelineId)}/export-dsl`,
      );
      const text = JSON.stringify(res.dsl, null, 2);
      const blob = new Blob([text], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${projectSlug}-${pipelineId}.coodance.dsl.json`;
      a.click();
      URL.revokeObjectURL(url);
      await navigator.clipboard?.writeText(text).catch(() => {});
      onNotify(isZh ? '✔ 已导出并复制流水线 DSL JSON' : '✔ Exported & copied pipeline DSL JSON', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const selectedNode = selectedNodeId
    ? draftGraph.nodes.find((n) => n.id === selectedNodeId) || null
    : null;
  const selectedMeta = selectedNode ? catalogByType[selectedNode.type] || null : null;

  const currentPipelineEvents = useMemo(
    () => liveEvents.filter((ev) => ev.projectSlug === projectSlug && ev.pipelineId === pipelineId),
    [liveEvents, projectSlug, pipelineId],
  );

  const selectedIsIterator = selectedNode?.type === 'control.iterator';

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-canvas relative">
      {/* Top Canvas Toolbar */}
      <div className="h-11 px-3 bg-panel border-b border-border-subtle flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Button
            size="xs"
            variant={paletteOpen ? 'default' : 'ghost'}
            onClick={() => setPaletteOpen((v) => !v)}
          >
            <Plus size={12} />
            <span>{isZh ? '节点库' : 'Nodes'}</span>
          </Button>

          <input
            type="text"
            value={draftGraph.name}
            onChange={(e) => {
              setDraftGraph((prev) => ({ ...prev, name: e.target.value }));
              setDirty(true);
            }}
            className="bg-transparent border border-transparent hover:border-border-subtle focus:border-accent rounded px-1.5 py-0.5 text-[13px] font-semibold text-text-primary focus:outline-none max-w-[220px]"
          />

          <span className="font-mono text-[10.5px] text-text-muted hidden sm:inline">
            {draftGraph.nodes.length}N · {draftGraph.edges.length}E
          </span>

          {validation && !validation.valid ? (
            <span
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-danger/15 border border-danger/35 text-danger text-[10.5px] font-medium"
              title={validation.errors.map((e) => e.message).join('\n')}
            >
              <AlertTriangle size={11} />
              <span>{validation.errors.length} {isZh ? '处图错误' : 'Errors'}</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald/10 border border-emerald/30 text-emerald text-[10px] font-mono">
              <CheckCircle2 size={10} />
              <span>DAG OK</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              setDraftGraph((prev) => autoLayoutGraph(prev));
              setDirty(true);
            }}
            title={isZh ? '自动分层排版' : 'Auto Layout'}
          >
            <LayoutGrid size={12} />
            <span className="hidden lg:inline">{isZh ? '自动排版' : 'Layout'}</span>
          </Button>

          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              setTplName(draftGraph.name);
              setTplDesc(draftGraph.description || '');
              setShowSaveTemplate(true);
            }}
          >
            <BookmarkPlus size={12} />
            <span className="hidden md:inline">{isZh ? '存为模板' : 'Save Template'}</span>
          </Button>

          <Button size="xs" variant="ghost" onClick={() => void handleExportDsl()}>
            <Download size={12} />
            <span className="hidden lg:inline">DSL</span>
          </Button>

          <Button
            size="xs"
            variant={dirty ? 'default' : 'ghost'}
            disabled={saving}
            onClick={() => void persistGraph(draftGraph)}
          >
            <Save size={12} />
            <span>{dirty ? (isZh ? '保存*' : 'Save*') : isZh ? '已保存' : 'Saved'}</span>
          </Button>

          <div className="h-4 w-px bg-border-subtle mx-0.5" />

          {isWaitingReview ? (
            <Button size="xs" variant="primary" onClick={() => void handleResumeReview()}>
              <PauseCircle size={12} />
              <span>{isZh ? '审校通过并继续' : 'Approve & Resume'}</span>
            </Button>
          ) : null}

          {isRunning || isWaitingReview ? (
            <Button size="xs" variant="danger" onClick={() => void handleCancelRun()}>
              <Square size={11} />
              <span>{isZh ? '取消运行' : 'Cancel'}</span>
            </Button>
          ) : (
            <Button size="xs" variant="primary" onClick={() => void triggerRun('full')}>
              <Play size={12} />
              <span>{isZh ? '运行全流程' : 'Run Pipeline'}</span>
            </Button>
          )}
        </div>
      </div>

      {/* Main Canvas + Floating Node Palette + Right Node Inspector */}
      <div className="flex-1 min-h-0 flex relative overflow-hidden">
        {/* Left Node Palette Drawer */}
        {paletteOpen ? (
          <aside className="w-[228px] h-full bg-panel/95 border-r border-border-subtle flex flex-col shrink-0 overflow-hidden z-10">
            <div className="px-3 py-2 border-b border-border-subtle flex items-center justify-between">
              <span className="text-[11px] font-semibold text-text-secondary uppercase tracking-wider">
                {selectedIsIterator
                  ? isZh
                    ? '向 Iterator 添加子节点'
                    : 'Add Inside Iterator'
                  : isZh
                    ? '模块节点库 (14)'
                    : 'Node Palette (14)'}
              </span>
              <button
                type="button"
                onClick={() => setPaletteOpen(false)}
                className="text-text-muted hover:text-text-primary cursor-pointer"
              >
                <X size={13} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-2 flex flex-col gap-3">
              {categories.map((cat) => {
                const items = modules.filter((m) => m.category === cat.id);
                return (
                  <div key={cat.id} className="flex flex-col gap-1">
                    <div className="px-1.5 text-[10px] font-semibold uppercase tracking-wider flex items-center gap-1.5 text-text-muted">
                      <span
                        className="w-1.5 h-1.5 rounded-full"
                        style={{ backgroundColor: cat.accentColor }}
                      />
                      <span>{isZh ? cat.title : cat.titleEn}</span>
                    </div>
                    {items.map((mod) => {
                      const canPlaceInside =
                        selectedIsIterator &&
                        !mod.isContainer &&
                        mod.type !== 'control.start' &&
                        mod.type !== 'control.end';
                      return (
                        <button
                          key={mod.type}
                          type="button"
                          onClick={() =>
                            addNodeToCanvas(mod.type, canPlaceInside ? selectedNode!.id : undefined)
                          }
                          className="w-full text-left px-2 py-1.5 rounded-[7px] bg-canvas/70 hover:bg-hover border border-border-subtle hover:border-border-strong transition-colors flex items-center gap-2 cursor-pointer"
                          title={isZh ? mod.description : mod.descriptionEn}
                        >
                          <span
                            className="w-5 h-5 rounded-[5px] flex items-center justify-center text-white shrink-0"
                            style={{ backgroundColor: mod.accentColor }}
                          >
                            {renderModuleIcon(mod.icon, 11)}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="text-[11.5px] font-medium text-text-primary truncate">
                              {isZh ? mod.title : mod.titleEn}
                            </div>
                          </div>
                          <Plus size={11} className="text-text-muted shrink-0" />
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </aside>
        ) : null}

        {/* Infinite @xyflow/react Canvas */}
        <div className="flex-1 min-w-0 h-full coodance-flow">
          <ReactFlow
            nodes={rfNodes}
            edges={rfEdges}
            nodeTypes={NODE_TYPES}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onNodeClick={(_e, n) => {
              setSelectedNodeId(n.id);
              setSelectedEdgeIds([]);
            }}
            onEdgeClick={(_e, edge) => {
              setSelectedEdgeIds([edge.id]);
              setSelectedNodeId(null);
            }}
            onPaneClick={() => {
              setSelectedNodeId(null);
              setSelectedEdgeIds([]);
            }}
            fitView
            fitViewOptions={{ padding: 0.16 }}
            minZoom={0.25}
            maxZoom={1.75}
            deleteKeyCode={['Backspace', 'Delete']}
          >
            <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="rgba(148,163,184,0.22)" />
            <Controls showInteractive={false} />
            <MiniMap
              nodeColor={(n) => {
                const raw = draftGraph.nodes.find((item) => item.id === n.id);
                return raw ? catalogByType[raw.type]?.accentColor || '#64748b' : '#64748b';
              }}
              maskColor="rgba(0,0,0,0.28)"
            />
          </ReactFlow>
        </div>

        {/* Right Node Inspector Drawer */}
        {selectedNode && selectedMeta ? (
          <NodeInspectorDrawer
            lang={lang}
            graph={draftGraph}
            node={selectedNode}
            meta={selectedMeta}
            catalogByType={catalogByType}
            runtimeState={state.nodeStates?.[selectedNode.id]}
            siblingPipelines={siblingPipelines}
            isPipelineRunning={isRunning}
            onChangeNode={(updated) => {
              setDraftGraph((prev) => ({
                ...prev,
                nodes: prev.nodes.map((n) => (n.id === updated.id ? updated : n)),
              }));
              setDirty(true);
            }}
            onDeleteNode={(nodeId) => {
              setDraftGraph((prev) => {
                const removedIds = new Set<string>([nodeId]);
                for (const n of prev.nodes) {
                  if (n.parentId === nodeId) removedIds.add(n.id);
                }
                return {
                  ...prev,
                  nodes: prev.nodes.filter((n) => !removedIds.has(n.id)),
                  edges: prev.edges.filter(
                    (e) => !removedIds.has(e.source) && !removedIds.has(e.target),
                  ),
                };
              });
              setSelectedNodeId(null);
              setDirty(true);
            }}
            onClose={() => setSelectedNodeId(null)}
            onRunSingleNode={(id) => void triggerRun('single-node', id)}
            onRunFromNode={(id) => void triggerRun('from-node', id)}
            onResumeReview={() => void handleResumeReview()}
            onOpenWorkbench={(id, kind) =>
              onOpenWorkbench(id, kind, selectedNode.label || selectedMeta.title)
            }
          />
        ) : null}
      </div>

      {/* Bottom Collapsible Run Console & History */}
      <div className="bg-panel border-t border-border-strong shrink-0">
        <div
          onClick={() => setConsoleOpen((v) => !v)}
          className="h-8 px-3 flex items-center justify-between gap-3 cursor-pointer hover:bg-hover/40 select-none"
        >
          <div className="flex items-center gap-2 text-[11px] font-medium text-text-secondary">
            <Terminal size={12} className="text-accent" />
            <span>{isZh ? '实时运行控制台与历史轨迹' : 'Execution Console & Run History'}</span>
            {isRunning ? (
              <span className="inline-flex items-center gap-1 text-accent font-mono text-[10.5px]">
                <Loader2 size={11} className="animate-spin" />
                <span>RUNNING</span>
              </span>
            ) : isWaitingReview ? (
              <span className="text-amber-400 font-mono text-[10.5px]">WAITING REVIEW</span>
            ) : (
              <span className="text-text-muted font-mono text-[10.5px]">
                {runs.length} {isZh ? '条历史记录' : 'runs'}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 text-text-muted">
            {consoleOpen ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
          </div>
        </div>

        {consoleOpen ? (
          <div className="h-[180px] border-t border-border-subtle flex flex-col">
            <div className="px-3 py-1 border-b border-border-subtle flex items-center gap-2 text-[11px]">
              <button
                type="button"
                onClick={() => setConsoleTab('logs')}
                className={cn(
                  'px-2 py-0.5 rounded cursor-pointer',
                  consoleTab === 'logs'
                    ? 'bg-accent/15 text-accent font-semibold'
                    : 'text-text-muted hover:text-text-primary',
                )}
              >
                {isZh ? '实时事件日志' : 'Live Logs'} ({currentPipelineEvents.length})
              </button>
              <button
                type="button"
                onClick={() => setConsoleTab('history')}
                className={cn(
                  'px-2 py-0.5 rounded cursor-pointer inline-flex items-center gap-1',
                  consoleTab === 'history'
                    ? 'bg-accent/15 text-accent font-semibold'
                    : 'text-text-muted hover:text-text-primary',
                )}
              >
                <History size={11} />
                <span>{isZh ? '历史运行记录' : 'Run History'} ({runs.length})</span>
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-2.5 font-mono text-[11px] bg-canvas/70">
              {consoleTab === 'logs' ? (
                currentPipelineEvents.length === 0 ? (
                  <div className="text-text-muted">
                    {isZh ? '点击「运行全流程」或任意节点卡片上的「试跑」即可查看逐节点实时日志。' : 'Click Run Pipeline or Test on any node to view live execution logs.'}
                  </div>
                ) : (
                  <div className="flex flex-col gap-1">
                    {currentPipelineEvents.map((ev, i) => (
                      <div key={i} className="flex items-start gap-2 leading-snug">
                        <span className="text-text-muted shrink-0">
                          {new Date(ev.timestamp).toLocaleTimeString()}
                        </span>
                        <span className="text-accent shrink-0">
                          [{ev.nodeId || 'pipeline'}]
                        </span>
                        <span
                          className={cn(
                            ev.level === 'error'
                              ? 'text-danger'
                              : ev.level === 'success'
                                ? 'text-emerald'
                                : ev.level === 'warn'
                                  ? 'text-amber-300'
                                  : 'text-text-primary',
                          )}
                        >
                          {ev.message}
                        </span>
                      </div>
                    ))}
                  </div>
                )
              ) : (
                <div className="flex flex-col gap-1.5">
                  {runs.map((r) => (
                    <div
                      key={r.runId}
                      className="px-2.5 py-1.5 rounded bg-panel border border-border-subtle flex items-center justify-between gap-2"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={cn(
                            'px-1.5 py-0.5 rounded text-[9.5px] uppercase font-bold',
                            r.status === 'succeeded'
                              ? 'bg-emerald/15 text-emerald'
                              : r.status === 'failed'
                                ? 'bg-danger/15 text-danger'
                                : r.status === 'waiting_review'
                                  ? 'bg-amber-500/15 text-amber-300'
                                  : 'bg-accent/15 text-accent',
                          )}
                        >
                          {r.status}
                        </span>
                        <span className="text-text-primary truncate">
                          {r.mode}
                          {r.targetNodeId ? ` (${r.targetNodeId})` : ''}
                        </span>
                        <span className="text-text-muted text-[10px]">
                          {new Date(r.startedAt).toLocaleString()}
                        </span>
                      </div>
                      <span className="text-text-secondary shrink-0">
                        {typeof r.durationMs === 'number' ? `${(r.durationMs / 1000).toFixed(1)}s` : '—'}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : null}
      </div>

      {/* Save As Global Custom Template Dialog */}
      <StudioDialog
        open={showSaveTemplate}
        onOpenChange={setShowSaveTemplate}
        title={isZh ? '另存为全局流水线模板' : 'Save as Global Pipeline Template'}
        description={
          isZh
            ? '保存后将持久化至 ~/.coodance/templates/，可在任意工程的模板库中直接一键调用。'
            : 'Persisted to ~/.coodance/templates/ for reuse across all projects.'
        }
        size="sm"
      >
        <div className="flex flex-col gap-3">
          <StudioInput
            placeholder={isZh ? '模板名称...' : 'Template name...'}
            value={tplName}
            onChange={(e) => setTplName(e.target.value)}
          />
          <StudioInput
            placeholder={isZh ? '模板用途简介...' : 'Description...'}
            value={tplDesc}
            onChange={(e) => setTplDesc(e.target.value)}
          />
          <StudioInput
            placeholder={isZh ? '标签（逗号分隔）' : 'Tags (comma-separated)'}
            value={tplTags}
            onChange={(e) => setTplTags(e.target.value)}
          />
          <div className="flex justify-end gap-2 pt-1">
            <Button size="sm" variant="ghost" onClick={() => setShowSaveTemplate(false)}>
              {isZh ? '取消' : 'Cancel'}
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={!tplName.trim()}
              onClick={() => void handleSaveAsTemplate()}
            >
              {isZh ? '保存模板' : 'Save Template'}
            </Button>
          </div>
        </div>
      </StudioDialog>
    </div>
  );
};

export const PipelineCanvasView: React.FC<PipelineCanvasViewProps> = (props) => (
  <ReactFlowProvider>
    <PipelineCanvasInner {...props} />
  </ReactFlowProvider>
);
