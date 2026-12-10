import fs from 'node:fs';
import {
  AppSettings,
  NodeRuntimeState,
  PipelineEdge,
  PipelineGraph,
  PipelineNode,
  PipelineRunEvent,
  PipelineRunLogEntry,
  PipelineRunRecord,
  PipelineState,
} from '../types/index.js';
import { PipelinePaths, ProjectPaths, scopePathsToPipeline } from '../infra/paths.js';
import {
  ModuleRegistry,
  defaultModuleRegistry,
} from '../modules/registry.js';
import {
  NodeExecutionContext,
  SubflowExecutionOptions,
  SubflowIterationResult,
} from '../modules/contract.js';
import {
  VariableScope,
  interpolateTemplateString,
  resolveExpressionValue,
  resolveNodeInputs,
} from './variableResolver.js';
import { validatePipelineGraph } from './graphValidator.js';
import {
  loadPipelineState,
  savePipelineRunRecord,
  savePipelineState,
} from './stateStore.js';

const MAX_LOGS_PER_RUN = 200;

export interface ExecutePipelineOptions {
  projectPaths: ProjectPaths;
  pipelineId: string;
  graph: PipelineGraph;
  settings: AppSettings;
  runId: string;
  mode: 'full' | 'single-node' | 'from-node';
  targetNodeId?: string;
  triggerInputs?: Record<string, unknown>;
  fromAgent?: boolean;
  abortSignal: AbortSignal;
  registry?: ModuleRegistry;
  siblingPipelines?: Record<string, PipelineGraph>;
  /** Resume context when continuing a paused `waiting_review` run */
  resumeFromRun?: PipelineRunRecord;
  approvedReviewNodeId?: string;
  approvedReviewPhase?: 'before' | 'after';
  onEvent?: (event: PipelineRunEvent) => void;
  onRecordUpdate?: (record: PipelineRunRecord) => void;
}

function collectReachableDownstream(startId: string, edges: PipelineEdge[]): Set<string> {
  const visited = new Set<string>([startId]);
  const queue = [startId];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    for (const e of edges) {
      if (e.source === curr && !visited.has(e.target)) {
        visited.add(e.target);
        queue.push(e.target);
      }
    }
  }
  return visited;
}

async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  onAbort?: () => void,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIdx = 0;
  let stopped = false;
  let hasError = false;
  let firstError: unknown;

  const runWorker = async () => {
    while (!stopped) {
      const idx = nextIdx++;
      if (idx >= items.length) return;
      try {
        results[idx] = await worker(items[idx], idx);
      } catch (err) {
        if (!hasError) {
          hasError = true;
          firstError = err;
        }
        stopped = true;
        onAbort?.();
        return;
      }
    }
  };

  const safeConcurrency = Number.isFinite(concurrency) ? Math.floor(concurrency) : 1;
  const count = Math.max(1, Math.min(safeConcurrency, items.length));
  await Promise.allSettled(Array.from({ length: count }, () => runWorker()));
  if (hasError) {
    throw firstError;
  }
  return results;
}

export async function executePipelineDag(
  options: ExecutePipelineOptions,
): Promise<PipelineRunRecord> {
  const registry = options.registry || defaultModuleRegistry;
  const { projectPaths, pipelinePaths, scopedPaths } = scopePathsToPipeline(
    options.projectPaths,
    options.pipelineId,
  );
  const { graph, settings, runId, mode, targetNodeId, abortSignal } = options;

  const validationGraph =
    graph.id === pipelinePaths.pipelineId ? graph : { ...graph, id: pipelinePaths.pipelineId };
  const validation = validatePipelineGraph(validationGraph, registry, {
    siblingPipelines: options.siblingPipelines,
  });
  if (!validation.valid) {
    const firstErr = validation.errors[0]?.message || 'Invalid pipeline graph';
    throw new Error(`流水线图校验失败：${firstErr}`);
  }

  const topNodes = graph.nodes.filter((n) => !n.parentId);
  const topNodeMap = new Map(topNodes.map((n) => [n.id, n]));
  const topEdges = graph.edges.filter(
    (e) => topNodeMap.has(e.source) && topNodeMap.has(e.target),
  );

  // Determine which top-level nodes are targeted in this run
  let targetSet: Set<string>;
  if (mode === 'single-node') {
    if (!targetNodeId || !topNodeMap.has(targetNodeId)) {
      throw new Error(`Target node "${targetNodeId}" not found in top-level pipeline graph.`);
    }
    targetSet = new Set([targetNodeId]);
  } else if (mode === 'from-node') {
    if (!targetNodeId || !topNodeMap.has(targetNodeId)) {
      throw new Error(`Target node "${targetNodeId}" not found in top-level pipeline graph.`);
    }
    targetSet = collectReachableDownstream(targetNodeId, topEdges);
  } else {
    targetSet = new Set(topNodes.map((n) => n.id));
  }

  const persistedState = loadPipelineState(pipelinePaths, graph);
  const nowIso = new Date().toISOString();

  // Track approved review breakpoints across resume cycles (handles parallel pauseBefore/pauseAfter cleanly)
  const approvedReviews: Record<string, { before?: boolean; after?: boolean }> = {};
  if (options.resumeFromRun?.approvedReviews) {
    for (const [nid, flags] of Object.entries(options.resumeFromRun.approvedReviews)) {
      approvedReviews[nid] = { ...flags };
    }
  }
  if (options.approvedReviewNodeId && options.approvedReviewPhase) {
    approvedReviews[options.approvedReviewNodeId] = {
      ...(approvedReviews[options.approvedReviewNodeId] || {}),
      [options.approvedReviewPhase]: true,
    };
  }

  // Seed node outputs ONLY from non-targeted cached nodes or already-executed resume nodes
  // (never leak stale outputs from previous runs into freshly targeted nodes, skipped branches, or Iterator children)
  const nodeOutputs: Record<string, Record<string, unknown>> = {};
  const nodeStates: Record<string, NodeRuntimeState> = {};
  const isNodeTargeted = (node: PipelineNode): boolean =>
    node.parentId ? targetSet.has(node.parentId) : targetSet.has(node.id);

  for (const node of graph.nodes) {
    const targeted = isNodeTargeted(node);
    const prev = options.resumeFromRun
      ? options.resumeFromRun.nodeStates[node.id] ?? (!targeted ? persistedState.nodeStates[node.id] : undefined)
      : persistedState.nodeStates[node.id];
    if (options.resumeFromRun && prev) {
      nodeStates[node.id] = { ...prev };
      if (
        !node.parentId &&
        prev.outputs &&
        (!targeted ||
          prev.status === 'succeeded' ||
          prev.status === 'waiting_review')
      ) {
        nodeOutputs[node.id] = prev.outputs;
      }
    } else if (!targeted && prev) {
      nodeStates[node.id] = { ...prev };
      if (!node.parentId && prev.outputs && prev.status === 'succeeded') {
        nodeOutputs[node.id] = prev.outputs;
      }
    } else {
      nodeStates[node.id] = { nodeId: node.id, status: 'idle' };
    }
  }

  const triggerInputs = options.resumeFromRun?.triggerInputs || options.triggerInputs || {};
  const externalPipelineOutputsCache = new Map<string, Record<string, unknown>>();

  const record: PipelineRunRecord = options.resumeFromRun
    ? {
        ...options.resumeFromRun,
        status: 'running',
        pausedNodeId: undefined,
        pausePhase: undefined,
        updatedAt: nowIso,
        approvedReviews,
        nodeStates,
        logs: [...options.resumeFromRun.logs],
      }
    : {
        runId,
        projectSlug: projectPaths.slug,
        pipelineId: pipelinePaths.pipelineId,
        mode,
        targetNodeId,
        status: 'running',
        startedAt: nowIso,
        updatedAt: nowIso,
        triggerInputs,
        approvedReviews,
        nodeStates,
        logs: [],
      };

  const pushLog = (
    level: PipelineRunLogEntry['level'],
    stage: string,
    message: string,
    nodeId?: string,
    progress?: number,
  ) => {
    record.logs.push({
      timestamp: new Date().toISOString(),
      nodeId,
      level,
      stage,
      progress,
      message,
    });
    if (record.logs.length > MAX_LOGS_PER_RUN) {
      record.logs = record.logs.slice(-MAX_LOGS_PER_RUN);
    }
    record.updatedAt = new Date().toISOString();
  };

  const emit = (ev: Omit<PipelineRunEvent, 'timestamp' | 'projectSlug' | 'pipelineId' | 'runId'>) => {
    const full: PipelineRunEvent = {
      ...ev,
      projectSlug: projectPaths.slug,
      pipelineId: pipelinePaths.pipelineId,
      runId,
      timestamp: new Date().toISOString(),
    };
    options.onEvent?.(full);
  };

  const syncStateToDisk = (persistFinalOutputs?: Record<string, unknown>) => {
    options.onRecordUpdate?.(record);
    // Avoid recreating a project/pipeline directory that was intentionally deleted while cancelling
    if (
      abortSignal.aborted &&
      (!fs.existsSync(projectPaths.root) || !fs.existsSync(pipelinePaths.root))
    ) {
      return;
    }
    const nextState: PipelineState = {
      pipelineId: pipelinePaths.pipelineId,
      updatedAt: new Date().toISOString(),
      lastRunId: runId,
      activeRunId:
        record.status === 'running' || record.status === 'waiting_review' ? runId : undefined,
      status: record.status,
      pausedNodeId: record.pausedNodeId,
      pausePhase: record.pausePhase,
      nodeStates: { ...record.nodeStates },
      finalOutputs:
        persistFinalOutputs !== undefined ? persistFinalOutputs : persistedState.finalOutputs,
    };
    savePipelineState(pipelinePaths, nextState);
    savePipelineRunRecord(pipelinePaths, record);
  };

  pushLog(
    'info',
    'run',
    options.resumeFromRun
      ? `恢复流水线执行 (node=${options.approvedReviewNodeId || 'auto'})`
      : `开始执行流水线 (mode=${mode}${targetNodeId ? `, target=${targetNodeId}` : ''})`,
  );
  syncStateToDisk();
  emit({
    type: 'run-started',
    status: 'running',
    message: options.resumeFromRun ? '恢复流水线运行...' : '启动流水线运行...',
  });

  // Track edge activation for conditional branching
  const activeEdgeIds = new Set<string>();
  const resolvedEdges = new Set<string>();

  // Helper to mark outgoing edges of a completed node as active or inactive
  const markOutgoingEdges = (sourceId: string, activeHandles?: string[]) => {
    for (const edge of topEdges) {
      if (edge.source !== sourceId) continue;
      resolvedEdges.add(edge.id);
      if (!activeHandles || activeHandles.length === 0) {
        activeEdgeIds.add(edge.id);
      } else {
        const handle = edge.sourceHandle || 'true';
        if (activeHandles.includes(handle)) {
          activeEdgeIds.add(edge.id);
        }
      }
    }
  };

  // Pre-seed already-completed nodes (non-targeted cached nodes or previously succeeded resume nodes)
  const completedNodes = new Set<string>();
  const skippedNodes = new Set<string>();
  const pendingAfterReviewNodes: PipelineNode[] = [];

  const getCachedConditionHandles = (node: PipelineNode, state?: NodeRuntimeState): string[] | undefined => {
    if (node.type === 'control.condition' && typeof state?.outputs?.branch === 'string') {
      return [String(state.outputs.branch)];
    }
    return undefined;
  };

  for (const node of topNodes) {
    if (!targetSet.has(node.id)) {
      completedNodes.add(node.id);
      markOutgoingEdges(node.id, getCachedConditionHandles(node, nodeStates[node.id]));
      continue;
    }

    if (options.resumeFromRun) {
      const prev = nodeStates[node.id];
      if (prev?.status === 'succeeded') {
        completedNodes.add(node.id);
        markOutgoingEdges(node.id, getCachedConditionHandles(node, prev));
      } else if (prev?.status === 'skipped') {
        skippedNodes.add(node.id);
        for (const e of topEdges) {
          if (e.source === node.id) resolvedEdges.add(e.id);
        }
      } else if (prev?.status === 'waiting_review' && prev.pausePhase === 'after') {
        if (approvedReviews[node.id]?.after) {
          // Approved post-execution review breakpoint -> mark succeeded and move downstream!
          prev.status = 'succeeded';
          prev.pausePhase = undefined;
          prev.completedAt = new Date().toISOString();
          completedNodes.add(node.id);
          markOutgoingEdges(node.id, getCachedConditionHandles(node, prev));
          emit({
            type: 'node-succeeded',
            nodeId: node.id,
            status: 'succeeded',
            message: `人工审校已通过：${node.label}`,
            outputs: prev.outputs,
          });
        } else {
          // Another parallel node from the same batch is still awaiting post-execution review
          pendingAfterReviewNodes.push(node);
        }
      }
    }
  }

  // Sub-flow executor for Iterator container nodes
  const executeSubflow = async (
    subOpts: SubflowExecutionOptions,
  ): Promise<SubflowIterationResult[]> => {
    const childNodes = graph.nodes.filter((n) => n.parentId === subOpts.parentNodeId);
    const childMap = new Map(childNodes.map((n) => [n.id, n]));
    const childEdges = graph.edges.filter(
      (e) => childMap.has(e.source) && childMap.has(e.target),
    );

    if (childNodes.length === 0) {
      return subOpts.items.map((item, index) => ({
        index,
        item,
        ok: true,
        outputs: { item, index },
      }));
    }

    let completedCount = 0;
    let failedCount = 0;
    let failFastTriggered = false;
    const subflowAbortController = new AbortController();
    const onParentAbort = () => {
      subflowAbortController.abort();
    };
    if (abortSignal.aborted) {
      subflowAbortController.abort();
    } else {
      abortSignal.addEventListener('abort', onParentAbort, { once: true });
    }
    const subflowSignal = subflowAbortController.signal;

    const runSingleIteration = async (
      item: unknown,
      index: number,
    ): Promise<SubflowIterationResult> => {
      if (abortSignal.aborted) {
        throw new Error('Pipeline run cancelled');
      }
      if (failFastTriggered || subflowSignal.aborted) {
        throw new Error('Iterator aborted due to fail-fast');
      }

      const iterAbortController = new AbortController();
      const onSubflowAbort = () => {
        iterAbortController.abort();
      };
      if (subflowSignal.aborted) {
        iterAbortController.abort();
      } else {
        subflowSignal.addEventListener('abort', onSubflowAbort, { once: true });
      }
      const iterSignal = iterAbortController.signal;

      const localOutputs: Record<string, Record<string, unknown>> = {};
      for (const [k, v] of Object.entries(nodeOutputs)) {
        if (!childMap.has(k)) {
          localOutputs[k] = v;
        }
      }
      const localDone = new Set<string>();
      const localSkipped = new Set<string>();
      const localActiveEdges = new Set<string>();
      const localResolvedEdges = new Set<string>();

      try {
        while (localDone.size + localSkipped.size < childNodes.length) {
          if (abortSignal.aborted) throw new Error('Pipeline run cancelled');
          if (failFastTriggered || subflowSignal.aborted) {
            throw new Error('Iterator aborted due to fail-fast');
          }
          if (iterSignal.aborted) {
            throw new Error('Iterator iteration aborted');
          }

          const ready: PipelineNode[] = [];
          for (const cn of childNodes) {
            if (localDone.has(cn.id) || localSkipped.has(cn.id)) continue;
            const incoming = childEdges.filter((e) => e.target === cn.id);
            if (incoming.every((e) => localResolvedEdges.has(e.id))) {
              if (incoming.length > 0 && !incoming.some((e) => localActiveEdges.has(e.id))) {
                localSkipped.add(cn.id);
                if (
                  !failFastTriggered &&
                  !subflowSignal.aborted &&
                  !iterSignal.aborted &&
                  nodeStates[cn.id]?.status !== 'succeeded' &&
                  nodeStates[cn.id]?.status !== 'failed'
                ) {
                  nodeStates[cn.id] = {
                    ...nodeStates[cn.id],
                    nodeId: cn.id,
                    status: 'skipped',
                    completedAt: new Date().toISOString(),
                    message: '上游分支未命中，已自动跳过',
                  };
                }
                for (const outE of childEdges.filter((e) => e.source === cn.id)) {
                  localResolvedEdges.add(outE.id);
                }
                continue;
              }
              ready.push(cn);
            }
          }

          if (ready.length === 0) break;

          const readySettled = await Promise.allSettled(
            ready.map(async (cn) => {
              if (abortSignal.aborted) throw new Error('Pipeline run cancelled');
              if (failFastTriggered || subflowSignal.aborted) {
                throw new Error('Iterator aborted due to fail-fast');
              }
              if (iterSignal.aborted) {
                throw new Error('Iterator iteration aborted');
              }

              if (cn.disabled) {
                localSkipped.add(cn.id);
                if (!failFastTriggered && !subflowSignal.aborted && !iterSignal.aborted) {
                  nodeStates[cn.id] = {
                    nodeId: cn.id,
                    status: 'skipped',
                    completedAt: new Date().toISOString(),
                    message: '节点已禁用，跳过执行',
                  };
                }
                for (const outE of childEdges.filter((e) => e.source === cn.id)) {
                  localResolvedEdges.add(outE.id);
                  localActiveEdges.add(outE.id);
                }
                return;
              }

              const def = registry.require(cn.type);
              const scope: VariableScope = {
                nodeOutputs: localOutputs,
                triggerInputs,
                item,
                index,
                projectPaths,
                currentPipelineId: pipelinePaths.pipelineId,
                externalPipelineOutputsCache,
              };
              const expectedInputTypes = Object.fromEntries(
                def.meta.inputs.map((p) => [p.key, p.type]),
              );
              const resolvedInputs = resolveNodeInputs(
                cn,
                graph,
                scope,
                def.meta.inputs.map((p) => p.key),
                localActiveEdges,
                expectedInputTypes,
              );

              const childCtx: NodeExecutionContext = {
                projectSlug: projectPaths.slug,
                pipelineId: pipelinePaths.pipelineId,
                runId,
                graph,
                node: cn,
                projectPaths,
                pipelinePaths,
                scopedPaths,
                settings,
                inputs: resolvedInputs,
                triggerInputs,
                fromAgent: options.fromAgent,
                abortSignal: iterSignal,
                resolveExpression: (expr) => resolveExpressionValue(expr, scope),
                interpolateText: (tpl) => interpolateTemplateString(tpl, scope),
                emitProgress: (progress, message, stage, level) => {
                  if (failFastTriggered || subflowSignal.aborted || iterSignal.aborted) return;
                  emit({
                    type: 'node-progress',
                    nodeId: cn.id,
                    status: 'running',
                    progress,
                    stage: stage || 'subflow',
                    message: `[#${index + 1}] ${message}`,
                    level: level || 'info',
                  });
                },
              };

              nodeStates[cn.id] = {
                ...nodeStates[cn.id],
                nodeId: cn.id,
                status: 'running',
                startedAt: nodeStates[cn.id]?.startedAt || new Date().toISOString(),
                error: undefined,
                message: `[#${index + 1}/${subOpts.items.length}] 正在执行 ${cn.label}...`,
              };
              emit({
                type: 'node-started',
                nodeId: cn.id,
                status: 'running',
                progress: 0,
                message: `[#${index + 1}/${subOpts.items.length}] 正在执行 ${cn.label}...`,
              });

              let res;
              try {
                res = await def.execute(childCtx);
              } catch (childErr) {
                const childMsg = childErr instanceof Error ? childErr.message : String(childErr);
                const cancelledChild = abortSignal.aborted;
                const alreadyAbortedSibling = !cancelledChild && (failFastTriggered || iterSignal.aborted);
                if (alreadyAbortedSibling) {
                  throw childErr;
                }
                if (!cancelledChild) {
                  iterAbortController.abort();
                  if (subOpts.errorStrategy === 'fail-fast') {
                    failFastTriggered = true;
                    subflowAbortController.abort();
                  }
                }
                nodeStates[cn.id] = {
                  ...nodeStates[cn.id],
                  nodeId: cn.id,
                  status: cancelledChild ? 'cancelled' : 'failed',
                  completedAt: new Date().toISOString(),
                  error: cancelledChild ? undefined : childMsg,
                  message: cancelledChild
                    ? '运行已取消'
                    : `[#${index + 1}/${subOpts.items.length}] ${childMsg}`,
                };
                if (!cancelledChild) {
                  emit({
                    type: 'node-failed',
                    nodeId: cn.id,
                    status: 'failed',
                    message: `[#${index + 1}/${subOpts.items.length}] ${childMsg}`,
                    level: 'error',
                  });
                }
                throw childErr;
              }

              if (abortSignal.aborted) {
                throw new Error('Pipeline run cancelled');
              }
              if (failFastTriggered || subflowSignal.aborted) {
                throw new Error('Iterator aborted due to fail-fast');
              }
              if (iterSignal.aborted) {
                throw new Error('Iterator iteration aborted');
              }

              localOutputs[cn.id] = res.outputs;
              localDone.add(cn.id);
              nodeStates[cn.id] = {
                ...nodeStates[cn.id],
                nodeId: cn.id,
                status: 'succeeded',
                completedAt: new Date().toISOString(),
                progress: 1,
                error: undefined,
                outputs: res.outputs,
                message: `[#${index + 1}/${subOpts.items.length}] ${res.summary || '执行成功'}`,
              };
              emit({
                type: 'node-succeeded',
                nodeId: cn.id,
                status: 'succeeded',
                progress: 1,
                message: `[#${index + 1}/${subOpts.items.length}] ${res.summary || '执行成功'}`,
                outputs: res.outputs,
                level: 'success',
              });

              for (const outE of childEdges.filter((e) => e.source === cn.id)) {
                localResolvedEdges.add(outE.id);
                if (
                  !res.activeHandles ||
                  res.activeHandles.length === 0 ||
                  res.activeHandles.includes(outE.sourceHandle || 'true')
                ) {
                  localActiveEdges.add(outE.id);
                }
              }
            }),
          );

          const firstRejected = readySettled.find(
            (r): r is PromiseRejectedResult => r.status === 'rejected',
          );
          if (firstRejected) {
            if (!abortSignal.aborted) {
              const abortedAt = new Date().toISOString();
              for (const cn of ready) {
                if (nodeStates[cn.id]?.status === 'running') {
                  nodeStates[cn.id] = {
                    ...nodeStates[cn.id],
                    nodeId: cn.id,
                    status: 'cancelled',
                    completedAt: abortedAt,
                    message: '同批次其他子节点失败，已中止执行',
                  };
                }
              }
            }
            throw firstRejected.reason;
          }
        }

        if (abortSignal.aborted) {
          throw new Error('Pipeline run cancelled');
        }
        if (failFastTriggered || subflowSignal.aborted) {
          throw new Error('Iterator aborted due to fail-fast');
        }

        // Collect outputs ONLY of terminal child nodes that actually executed in this iteration
        const leafNodes = childNodes.filter(
          (cn) => !childEdges.some((e) => e.source === cn.id) && localDone.has(cn.id) && localOutputs[cn.id],
        );
        const aggregated: Record<string, unknown> = {};
        for (const leaf of leafNodes) {
          Object.assign(aggregated, localOutputs[leaf.id]);
        }

        completedCount++;
        subOpts.onItemComplete?.({
          total: subOpts.items.length,
          completed: completedCount,
          failed: failedCount,
        });

        return {
          index,
          item,
          ok: true,
          outputs: aggregated,
        };
      } catch (err) {
        if (abortSignal.aborted) {
          throw err;
        }
        if (subOpts.errorStrategy === 'fail-fast') {
          failFastTriggered = true;
          subflowAbortController.abort();
          throw err;
        }
        const msg = err instanceof Error ? err.message : String(err);
        completedCount++;
        failedCount++;
        subOpts.onItemComplete?.({
          total: subOpts.items.length,
          completed: completedCount,
          failed: failedCount,
        });

        return {
          index,
          item,
          ok: false,
          error: msg,
        };
      } finally {
        subflowSignal.removeEventListener('abort', onSubflowAbort);
      }
    };

    try {
      return await runWithConcurrency(
        subOpts.items,
        subOpts.concurrency,
        runSingleIteration,
        () => {
          subflowAbortController.abort();
        },
      );
    } finally {
      abortSignal.removeEventListener('abort', onParentAbort);
      if (failFastTriggered && !abortSignal.aborted) {
        const abortedAt = new Date().toISOString();
        for (const cn of childNodes) {
          if (nodeStates[cn.id]?.status === 'running') {
            nodeStates[cn.id] = {
              ...nodeStates[cn.id],
              nodeId: cn.id,
              status: 'cancelled',
              completedAt: abortedAt,
              message: '同容器其他节点失败 (fail-fast)，已中止执行',
            };
          }
        }
      }
    }
  };

  let pausedInfo: { nodeId: string; phase: 'before' | 'after' } | null = null;
  let runError: string | null = null;

  // If another parallel node from a previous batch is still awaiting post-execution review,
  // pause on it immediately without re-executing it!
  if (pendingAfterReviewNodes.length > 0) {
    const nextPending = pendingAfterReviewNodes[0];
    pausedInfo = { nodeId: nextPending.id, phase: 'after' };
    emit({
      type: 'node-waiting-review',
      nodeId: nextPending.id,
      status: 'waiting_review',
      pausePhase: 'after',
      progress: 1,
      message:
        nodeStates[nextPending.id]?.message ||
        `等待人工审校确认后继续下游：${nextPending.label}`,
      outputs: nodeStates[nextPending.id]?.outputs,
    });
  }

  try {
    while (!pausedInfo && completedNodes.size + skippedNodes.size < topNodes.length) {
      if (abortSignal.aborted) {
        throw new Error('Pipeline run cancelled by user');
      }

      const readyNodes: PipelineNode[] = [];
      let progressedSkipping = false;

      for (const node of topNodes) {
        if (completedNodes.has(node.id) || skippedNodes.has(node.id)) continue;

        const incoming = topEdges.filter((e) => e.target === node.id);
        const allIncomingResolved = incoming.every((e) => resolvedEdges.has(e.id));
        if (!allIncomingResolved) continue;

        // If node has incoming edges, check whether at least one is active (conditional dead-branch pruning).
        // Never skip the explicitly targeted root node in single-node or from-node mode.
        const isExplicitTarget =
          (mode === 'single-node' || mode === 'from-node') && node.id === targetNodeId;
        if (!isExplicitTarget && incoming.length > 0 && !incoming.some((e) => activeEdgeIds.has(e.id))) {
          const skippedAt = new Date().toISOString();
          skippedNodes.add(node.id);
          nodeStates[node.id] = {
            nodeId: node.id,
            status: 'skipped',
            completedAt: skippedAt,
            message: '上游分支未命中，已自动跳过',
          };
          for (const child of graph.nodes) {
            if (child.parentId === node.id) {
              nodeStates[child.id] = {
                nodeId: child.id,
                status: 'skipped',
                completedAt: skippedAt,
                message: '父遍历容器未命中分支，已自动跳过',
              };
            }
          }
          for (const outE of topEdges.filter((e) => e.source === node.id)) {
            resolvedEdges.add(outE.id);
          }
          emit({
            type: 'node-skipped',
            nodeId: node.id,
            status: 'skipped',
            message: `已跳过节点：${node.label}`,
          });
          progressedSkipping = true;
          continue;
        }

        readyNodes.push(node);
      }

      if (readyNodes.length === 0) {
        if (progressedSkipping) continue;
        break;
      }

      // Check pre-execution Human-in-the-Loop review breakpoints before running the frontier
      // (skip breakpoints during explicit single-node testing)
      const pauseBeforeCandidate =
        mode === 'single-node'
          ? undefined
          : readyNodes.find(
              (n) =>
                !n.disabled &&
                n.reviewBreakpoint?.pauseBefore &&
                !approvedReviews[n.id]?.before,
            );

      if (pauseBeforeCandidate) {
        pausedInfo = { nodeId: pauseBeforeCandidate.id, phase: 'before' };
        nodeStates[pauseBeforeCandidate.id] = {
          ...nodeStates[pauseBeforeCandidate.id],
          nodeId: pauseBeforeCandidate.id,
          status: 'waiting_review',
          pausePhase: 'before',
          message:
            pauseBeforeCandidate.reviewBreakpoint?.note ||
            `等待人工审校与编辑后继续执行：${pauseBeforeCandidate.label}`,
        };
        pushLog(
          'warn',
          'review',
          `已在「${pauseBeforeCandidate.label}」执行前暂停，等待人工确认或展开工作台精调。`,
          pauseBeforeCandidate.id,
        );
        emit({
          type: 'node-waiting-review',
          nodeId: pauseBeforeCandidate.id,
          status: 'waiting_review',
          pausePhase: 'before',
          message: nodeStates[pauseBeforeCandidate.id].message!,
        });
        break;
      }

      // Execute all ready nodes in parallel!
      const batchResults = await Promise.all(
        readyNodes.map(async (node) => {
          if (node.disabled) {
            return { node, skipped: true as const };
          }

          const def = registry.require(node.type);
          const startedAt = new Date().toISOString();
          const t0 = Date.now();

          const scope: VariableScope = {
            nodeOutputs,
            triggerInputs,
            projectPaths,
            currentPipelineId: pipelinePaths.pipelineId,
            externalPipelineOutputsCache,
          };

          const isExplicitTarget =
            (mode === 'single-node' || mode === 'from-node') && node.id === targetNodeId;
          const hasAnyActiveIncoming = topEdges.some(
            (e) => e.target === node.id && activeEdgeIds.has(e.id),
          );
          const expectedInputTypes = Object.fromEntries(
            def.meta.inputs.map((p) => [p.key, p.type]),
          );
          const resolvedInputs = resolveNodeInputs(
            node,
            graph,
            scope,
            def.meta.inputs.map((p) => p.key),
            isExplicitTarget && !hasAnyActiveIncoming ? undefined : activeEdgeIds,
            expectedInputTypes,
          );

          nodeStates[node.id] = {
            nodeId: node.id,
            status: 'running',
            startedAt,
            progress: 0,
            inputs: resolvedInputs,
            message: `正在执行 ${node.label}...`,
          };
          pushLog('info', 'node-start', `开始执行节点：${node.label}`, node.id, 0);
          syncStateToDisk();
          emit({
            type: 'node-started',
            nodeId: node.id,
            status: 'running',
            progress: 0,
            message: `正在执行 ${node.label}...`,
          });

          const execCtx: NodeExecutionContext = {
            projectSlug: projectPaths.slug,
            pipelineId: pipelinePaths.pipelineId,
            runId,
            graph,
            node,
            projectPaths,
            pipelinePaths,
            scopedPaths,
            settings,
            inputs: resolvedInputs,
            triggerInputs,
            fromAgent: options.fromAgent,
            abortSignal,
            resolveExpression: (expr) => resolveExpressionValue(expr, scope),
            interpolateText: (tpl) => interpolateTemplateString(tpl, scope),
            emitProgress: (progress, message, stage, level) => {
              const clamped = Math.max(0, Math.min(1, progress));
              nodeStates[node.id] = {
                ...nodeStates[node.id],
                progress: clamped,
                message,
              };
              pushLog(level || 'info', stage || node.type, message, node.id, clamped);
              emit({
                type: 'node-progress',
                nodeId: node.id,
                status: 'running',
                progress: clamped,
                stage: stage || node.type,
                message,
                level: level || 'info',
              });
            },
            executeSubflow: def.meta.isContainer ? executeSubflow : undefined,
          };

          try {
            const res = await def.execute(execCtx);
            const durationMs = Date.now() - t0;
            const completedAt = new Date().toISOString();
            return {
              node,
              skipped: false as const,
              ok: true as const,
              result: res,
              durationMs,
              completedAt,
            };
          } catch (err) {
            const durationMs = Date.now() - t0;
            const msg = err instanceof Error ? err.message : String(err);
            return {
              node,
              skipped: false as const,
              ok: false as const,
              error: msg,
              durationMs,
              completedAt: new Date().toISOString(),
            };
          }
        }),
      );

      if (abortSignal.aborted) {
        for (const item of batchResults) {
          if (item.skipped) continue;
          nodeStates[item.node.id] = {
            ...nodeStates[item.node.id],
            status: 'cancelled',
            pausePhase: undefined,
            completedAt: item.completedAt,
            durationMs: item.durationMs,
            message: '运行已取消',
          };
        }
        throw new Error('Pipeline run cancelled by user');
      }

      for (const item of batchResults) {
        if (item.skipped) {
          const skippedAt = new Date().toISOString();
          skippedNodes.add(item.node.id);
          nodeStates[item.node.id] = {
            nodeId: item.node.id,
            status: 'skipped',
            completedAt: skippedAt,
            message: '节点已禁用，跳过执行',
          };
          for (const child of graph.nodes) {
            if (child.parentId === item.node.id) {
              nodeStates[child.id] = {
                nodeId: child.id,
                status: 'skipped',
                completedAt: skippedAt,
                message: '父遍历容器已禁用，跳过执行',
              };
            }
          }
          markOutgoingEdges(item.node.id);
          emit({
            type: 'node-skipped',
            nodeId: item.node.id,
            status: 'skipped',
            message: `已跳过禁用节点：${item.node.label}`,
          });
          continue;
        }

        if (!item.ok) {
          nodeStates[item.node.id] = {
            ...nodeStates[item.node.id],
            status: 'failed',
            completedAt: item.completedAt,
            durationMs: item.durationMs,
            error: item.error,
            message: item.error,
          };
          pushLog('error', 'node-error', `节点「${item.node.label}」失败：${item.error}`, item.node.id, 1);
          emit({
            type: 'node-failed',
            nodeId: item.node.id,
            status: 'failed',
            message: item.error,
            level: 'error',
          });
          runError = `节点「${item.node.label}」执行失败: ${item.error}`;
          continue;
        }

        nodeOutputs[item.node.id] = item.result.outputs;

        // Post-execution Human-in-the-Loop breakpoint check
        if (
          item.node.reviewBreakpoint?.pauseAfter &&
          mode !== 'single-node' &&
          !approvedReviews[item.node.id]?.after
        ) {
          if (!pausedInfo) {
            pausedInfo = { nodeId: item.node.id, phase: 'after' };
          }
          nodeStates[item.node.id] = {
            ...nodeStates[item.node.id],
            status: 'waiting_review',
            pausePhase: 'after',
            completedAt: item.completedAt,
            durationMs: item.durationMs,
            progress: 1,
            outputs: item.result.outputs,
            iterationStats: item.result.iterationStats,
            message:
              item.node.reviewBreakpoint.note ||
              `${item.result.summary || '已完成'} · 等待人工审校确认后继续下游`,
          };
          pushLog(
            'warn',
            'review',
            `节点「${item.node.label}」执行完成并暂停等待人工审校。`,
            item.node.id,
            1,
          );
          emit({
            type: 'node-waiting-review',
            nodeId: item.node.id,
            status: 'waiting_review',
            pausePhase: 'after',
            progress: 1,
            message: nodeStates[item.node.id].message!,
            outputs: item.result.outputs,
          });
          continue;
        }

        completedNodes.add(item.node.id);
        markOutgoingEdges(item.node.id, item.result.activeHandles);
        nodeStates[item.node.id] = {
          ...nodeStates[item.node.id],
          status: 'succeeded',
          completedAt: item.completedAt,
          durationMs: item.durationMs,
          progress: 1,
          outputs: item.result.outputs,
          iterationStats: item.result.iterationStats,
          message: item.result.summary || '执行成功',
        };
        pushLog(
          'success',
          'node-done',
          `节点「${item.node.label}」完成 (${(item.durationMs / 1000).toFixed(2)}s)${item.result.summary ? ` · ${item.result.summary}` : ''}`,
          item.node.id,
          1,
        );
        emit({
          type: 'node-succeeded',
          nodeId: item.node.id,
          status: 'succeeded',
          progress: 1,
          message: item.result.summary || '执行成功',
          outputs: item.result.outputs,
          level: 'success',
        });
      }

      syncStateToDisk();
      if (runError || pausedInfo) {
        break;
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (abortSignal.aborted || msg.toLowerCase().includes('cancelled')) {
      const cancelledAt = new Date().toISOString();
      for (const ns of Object.values(nodeStates)) {
        if (ns && (ns.status === 'running' || ns.status === 'waiting_review')) {
          ns.status = 'cancelled';
          ns.pausePhase = undefined;
          ns.completedAt = cancelledAt;
          ns.message = '运行已取消';
        }
      }
      record.status = 'cancelled';
      record.pausedNodeId = undefined;
      record.pausePhase = undefined;
      record.error = '运行已被取消';
      record.completedAt = cancelledAt;
      record.durationMs = Date.now() - Date.parse(record.startedAt);
      pushLog('warn', 'run', '流水线运行已被用户取消');
      syncStateToDisk();
      emit({
        type: 'run-cancelled',
        status: 'cancelled',
        message: '流水线运行已取消',
        level: 'warn',
      });
      return record;
    }
    runError = msg;
  }

  // Finalize run status
  if (runError) {
    record.status = 'failed';
    record.error = runError;
    record.completedAt = new Date().toISOString();
    record.durationMs = Date.now() - Date.parse(record.startedAt);
    syncStateToDisk();
    emit({
      type: 'run-failed',
      status: 'failed',
      message: runError,
      level: 'error',
    });
    return record;
  }

  if (pausedInfo) {
    record.status = 'waiting_review';
    record.pausedNodeId = pausedInfo.nodeId;
    record.pausePhase = pausedInfo.phase;
    record.updatedAt = new Date().toISOString();
    syncStateToDisk();
    return record;
  }

  // Aggregate finalOutputs ONLY from executed End nodes (or executed targeted leaf nodes)
  const executedEndNodes = topNodes.filter(
    (n) => n.type === 'control.end' && targetSet.has(n.id) && completedNodes.has(n.id) && nodeOutputs[n.id],
  );
  const finalOutputs: Record<string, unknown> = {};
  if (executedEndNodes.length > 0) {
    for (const en of executedEndNodes) {
      Object.assign(finalOutputs, nodeOutputs[en.id]);
    }
  } else {
    const targetCompleted = topNodes.filter(
      (n) => targetSet.has(n.id) && completedNodes.has(n.id) && nodeOutputs[n.id],
    );
    const leafCompleted = targetCompleted.filter(
      (n) => !topEdges.some((e) => e.source === n.id && targetSet.has(e.target) && completedNodes.has(e.target)),
    );
    for (const ln of leafCompleted.length > 0 ? leafCompleted : targetCompleted) {
      Object.assign(finalOutputs, nodeOutputs[ln.id]);
    }
  }

  record.status = 'succeeded';
  record.finalOutputs = finalOutputs;
  record.completedAt = new Date().toISOString();
  record.durationMs = Date.now() - Date.parse(record.startedAt);
  pushLog(
    'success',
    'run',
    `流水线执行成功，总耗时 ${((record.durationMs || 0) / 1000).toFixed(2)}s`,
  );
  // Preserve previously exported pipeline finalOutputs during partial single-node runs
  // unless an explicit control.end node executed or no finalOutputs existed yet.
  const shouldUpdateStateFinalOutputs =
    mode === 'full' || executedEndNodes.length > 0 || !persistedState.finalOutputs;
  syncStateToDisk(shouldUpdateStateFinalOutputs ? finalOutputs : persistedState.finalOutputs);
  emit({
    type: 'run-completed',
    status: 'succeeded',
    progress: 1,
    message: `流水线执行完成 (${((record.durationMs || 0) / 1000).toFixed(1)}s)`,
    outputs: finalOutputs,
    level: 'success',
  });

  return record;
}
