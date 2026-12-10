import crypto from 'node:crypto';
import {
  AppSettings,
  PipelineGraph,
  PipelineRunEvent,
  PipelineRunRecord,
} from '../types/index.js';
import { ProjectPaths, resolvePipelinePaths, sanitizePipelineId } from '../infra/paths.js';
import { ModuleRegistry, defaultModuleRegistry } from '../modules/registry.js';
import { executePipelineDag } from './dagScheduler.js';
import { validatePipelineGraph } from './graphValidator.js';
import {
  listPipelineRunRecords,
  loadPipelineRunRecord,
  loadPipelineState,
  savePipelineRunRecord,
  savePipelineState,
} from './stateStore.js';

export interface StartPipelineRunParams {
  projectPaths: ProjectPaths;
  pipelineId: string;
  graph: PipelineGraph;
  settings: AppSettings;
  mode?: 'full' | 'single-node' | 'from-node';
  targetNodeId?: string;
  triggerInputs?: Record<string, unknown>;
  fromAgent?: boolean;
  siblingPipelines?: Record<string, PipelineGraph>;
  onEvent?: (event: PipelineRunEvent) => void;
}

export interface ResumePipelineRunParams {
  projectPaths: ProjectPaths;
  pipelineId: string;
  runId: string;
  graph: PipelineGraph;
  settings: AppSettings;
  fromAgent?: boolean;
  siblingPipelines?: Record<string, PipelineGraph>;
  onEvent?: (event: PipelineRunEvent) => void;
}

interface ActiveRunHandle {
  runId: string;
  projectSlug: string;
  pipelineId: string;
  abortController: AbortController;
  record: PipelineRunRecord;
  promise: Promise<PipelineRunRecord>;
}

/**
 * Coordinates concurrent multi-pipeline executions across projects, supporting
 * live cancellation, pause/resume Human-in-the-Loop review breakpoints, and event broadcasting.
 */
export class PipelineRunner {
  private activeRuns = new Map<string, ActiveRunHandle>();
  private listeners = new Set<(event: PipelineRunEvent) => void>();

  constructor(private registry: ModuleRegistry = defaultModuleRegistry) {}

  subscribe(listener: (event: PipelineRunEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitAll(event: PipelineRunEvent, localCb?: (event: PipelineRunEvent) => void): void {
    localCb?.(event);
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // isolate subscriber exceptions
      }
    }
  }

  getActiveRunCount(): number {
    return this.activeRuns.size;
  }

  listActiveRuns(projectSlug?: string): PipelineRunRecord[] {
    return Array.from(this.activeRuns.values())
      .filter((h) => !projectSlug || h.projectSlug === projectSlug)
      .map((h) => h.record);
  }

  getRun(
    projectPaths: ProjectPaths,
    pipelineId: string,
    runId: string,
  ): PipelineRunRecord | null {
    const safePipelineId = sanitizePipelineId(pipelineId);
    const active = this.activeRuns.get(runId);
    if (active && active.projectSlug === projectPaths.slug && active.pipelineId === safePipelineId) {
      return active.record;
    }
    const pPaths = resolvePipelinePaths(projectPaths, safePipelineId);
    return loadPipelineRunRecord(pPaths, runId);
  }

  listRuns(projectPaths: ProjectPaths, pipelineId: string, limit = 20): PipelineRunRecord[] {
    const safePipelineId = sanitizePipelineId(pipelineId);
    const pPaths = resolvePipelinePaths(projectPaths, safePipelineId);
    const map = new Map<string, PipelineRunRecord>();
    for (const rec of listPipelineRunRecords(pPaths, limit)) {
      map.set(rec.runId, rec);
    }
    for (const h of this.activeRuns.values()) {
      if (h.projectSlug === projectPaths.slug && h.pipelineId === safePipelineId) {
        map.set(h.runId, h.record);
      }
    }
    return Array.from(map.values())
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, limit);
  }

  private assertCanStartRun(
    projectSlug: string,
    pipelineId: string,
    settings: AppSettings,
    graph: PipelineGraph,
    siblingPipelines?: Record<string, PipelineGraph>,
    mode?: 'full' | 'single-node' | 'from-node',
    targetNodeId?: string,
  ): void {
    const safePipelineId = sanitizePipelineId(pipelineId);
    const maxConcurrent = Math.max(1, settings.pipeline?.maxConcurrentPipelines || 4);
    if (this.activeRuns.size >= maxConcurrent) {
      throw new Error(
        `当前并发运行的流水线已达上限 (${maxConcurrent})，请等待任一流水线完成或调大设置中的并发配额。`,
      );
    }

    for (const existing of this.activeRuns.values()) {
      if (existing.projectSlug === projectSlug && existing.pipelineId === safePipelineId) {
        throw new Error(
          `流水线 "${safePipelineId}" 正在运行中 (runId=${existing.runId})，请先等待完成或取消当前运行。`,
        );
      }
    }

    const validationGraph = graph.id === safePipelineId ? graph : { ...graph, id: safePipelineId };
    const validation = validatePipelineGraph(validationGraph, this.registry, {
      siblingPipelines,
    });
    if (!validation.valid) {
      const firstErr = validation.errors[0]?.message || 'Invalid pipeline graph';
      throw new Error(`流水线图校验失败：${firstErr}`);
    }

    if (mode === 'single-node' || mode === 'from-node') {
      const existsTop = graph.nodes.some((n) => !n.parentId && n.id === targetNodeId);
      if (!targetNodeId || !existsTop) {
        throw new Error(`Target node "${targetNodeId}" not found in top-level pipeline graph.`);
      }
    }
  }

  startRun(params: StartPipelineRunParams): { runId: string; promise: Promise<PipelineRunRecord> } {
    const safePipelineId = sanitizePipelineId(params.pipelineId);
    const mode = params.mode || 'full';
    this.assertCanStartRun(
      params.projectPaths.slug,
      safePipelineId,
      params.settings,
      params.graph,
      params.siblingPipelines,
      mode,
      params.targetNodeId,
    );

    const runId = crypto.randomUUID();
    const abortController = new AbortController();
    const now = new Date().toISOString();

    const initialRecord: PipelineRunRecord = {
      runId,
      projectSlug: params.projectPaths.slug,
      pipelineId: safePipelineId,
      mode,
      targetNodeId: params.targetNodeId,
      status: 'running',
      startedAt: now,
      updatedAt: now,
      triggerInputs: params.triggerInputs || {},
      nodeStates: {},
      logs: [],
    };

    const handle: ActiveRunHandle = {
      runId,
      projectSlug: params.projectPaths.slug,
      pipelineId: safePipelineId,
      abortController,
      record: initialRecord,
      promise: Promise.resolve(initialRecord),
    };
    this.activeRuns.set(runId, handle);

    const promise = executePipelineDag({
      projectPaths: params.projectPaths,
      pipelineId: safePipelineId,
      graph: params.graph,
      settings: params.settings,
      runId,
      mode,
      targetNodeId: params.targetNodeId,
      triggerInputs: params.triggerInputs,
      fromAgent: params.fromAgent,
      abortSignal: abortController.signal,
      registry: this.registry,
      siblingPipelines: params.siblingPipelines,
      onEvent: (ev) => this.emitAll(ev, params.onEvent),
      onRecordUpdate: (rec) => {
        handle.record = rec;
      },
    })
      .then((finalRec) => {
        handle.record = finalRec;
        return finalRec;
      })
      .finally(() => {
        this.activeRuns.delete(runId);
      });

    handle.promise = promise;
    return { runId, promise };
  }

  resumeRun(params: ResumePipelineRunParams): { runId: string; promise: Promise<PipelineRunRecord> } {
    const safePipelineId = sanitizePipelineId(params.pipelineId);
    const pPaths = resolvePipelinePaths(params.projectPaths, safePipelineId);
    const saved = loadPipelineRunRecord(pPaths, params.runId);
    if (!saved) {
      throw new Error(`Run "${params.runId}" not found for pipeline "${safePipelineId}".`);
    }
    if (saved.status !== 'waiting_review' || !saved.pausedNodeId) {
      throw new Error(
        `Run "${params.runId}" is not waiting for review (status=${saved.status}).`,
      );
    }

    this.assertCanStartRun(
      params.projectPaths.slug,
      safePipelineId,
      params.settings,
      params.graph,
      params.siblingPipelines,
      saved.mode,
      saved.targetNodeId,
    );

    const abortController = new AbortController();
    const handlePlaceholder: ActiveRunHandle = {
      runId: saved.runId,
      projectSlug: params.projectPaths.slug,
      pipelineId: safePipelineId,
      abortController,
      record: { ...saved, status: 'running' },
      promise: Promise.resolve(saved),
    };
    this.activeRuns.set(saved.runId, handlePlaceholder);

    const promise = executePipelineDag({
      projectPaths: params.projectPaths,
      pipelineId: safePipelineId,
      graph: params.graph,
      settings: params.settings,
      runId: saved.runId,
      mode: saved.mode,
      targetNodeId: saved.targetNodeId,
      triggerInputs: saved.triggerInputs,
      fromAgent: params.fromAgent,
      abortSignal: abortController.signal,
      registry: this.registry,
      siblingPipelines: params.siblingPipelines,
      resumeFromRun: saved,
      approvedReviewNodeId: saved.pausedNodeId,
      approvedReviewPhase: saved.pausePhase || 'before',
      onEvent: (ev) => this.emitAll(ev, params.onEvent),
      onRecordUpdate: (rec) => {
        handlePlaceholder.record = rec;
      },
    })
      .then((finalRec) => {
        handlePlaceholder.record = finalRec;
        return finalRec;
      })
      .finally(() => {
        this.activeRuns.delete(saved.runId);
      });

    handlePlaceholder.promise = promise;
    return { runId: saved.runId, promise };
  }

  cancelRun(projectPaths: ProjectPaths, pipelineId: string, runId: string): boolean {
    const safePipelineId = sanitizePipelineId(pipelineId);
    const active = this.activeRuns.get(runId);
    if (active && active.projectSlug === projectPaths.slug && active.pipelineId === safePipelineId) {
      active.abortController.abort();
      return true;
    }

    // If run is paused in waiting_review on disk, transition it to cancelled cleanly
    const pPaths = resolvePipelinePaths(projectPaths, safePipelineId);
    const saved = loadPipelineRunRecord(pPaths, runId);
    if (saved && saved.status === 'waiting_review') {
      saved.status = 'cancelled';
      saved.completedAt = new Date().toISOString();
      saved.updatedAt = saved.completedAt;
      saved.error = '人工审校断点已取消';
      for (const ns of Object.values(saved.nodeStates || {})) {
        if (ns && (ns.status === 'waiting_review' || ns.status === 'running')) {
          ns.status = 'cancelled';
          ns.pausePhase = undefined;
          ns.completedAt = saved.completedAt;
          ns.message = '人工审校断点已取消';
        }
      }
      saved.pausedNodeId = undefined;
      saved.pausePhase = undefined;
      savePipelineRunRecord(pPaths, saved);

      const state = loadPipelineState(pPaths);
      const isCurrentStateRun =
        state.activeRunId === runId ||
        (!state.activeRunId && state.lastRunId === runId);
      if (isCurrentStateRun) {
        state.status = 'cancelled';
        state.activeRunId = undefined;
        state.pausedNodeId = undefined;
        state.pausePhase = undefined;
        state.nodeStates = { ...state.nodeStates, ...saved.nodeStates };
        savePipelineState(pPaths, state);

        this.emitAll({
          type: 'run-cancelled',
          projectSlug: projectPaths.slug,
          pipelineId: safePipelineId,
          runId,
          status: 'cancelled',
          message: '已取消等待审校的流水线运行',
          level: 'warn',
          timestamp: new Date().toISOString(),
        });
      }
      return true;
    }

    return false;
  }

  cancelActiveRunsForScope(projectSlug: string, pipelineId?: string): number {
    const safePipelineId = pipelineId ? sanitizePipelineId(pipelineId) : undefined;
    let cancelled = 0;
    for (const handle of this.activeRuns.values()) {
      if (handle.projectSlug !== projectSlug) continue;
      if (safePipelineId && handle.pipelineId !== safePipelineId) continue;
      handle.abortController.abort();
      cancelled++;
    }
    return cancelled;
  }

  async cancelActiveRunsForScopeAndWait(
    projectSlug: string,
    pipelineId?: string,
    timeoutMs = 4000,
  ): Promise<number> {
    const safePipelineId = pipelineId ? sanitizePipelineId(pipelineId) : undefined;
    const matching: ActiveRunHandle[] = [];
    for (const handle of this.activeRuns.values()) {
      if (handle.projectSlug !== projectSlug) continue;
      if (safePipelineId && handle.pipelineId !== safePipelineId) continue;
      handle.abortController.abort();
      matching.push(handle);
    }
    if (matching.length > 0) {
      await Promise.race([
        Promise.allSettled(matching.map((h) => h.promise)),
        new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
      ]);
    }
    return matching.length;
  }

  cancelAllActiveRuns(): number {
    let cancelled = 0;
    for (const handle of this.activeRuns.values()) {
      handle.abortController.abort();
      cancelled++;
    }
    return cancelled;
  }

  async cancelAllActiveRunsAndWait(timeoutMs = 3000): Promise<number> {
    const handles = Array.from(this.activeRuns.values());
    for (const handle of handles) {
      handle.abortController.abort();
    }
    if (handles.length > 0) {
      await Promise.race([
        Promise.allSettled(handles.map((h) => h.promise)),
        new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
      ]);
    }
    return handles.length;
  }
}

export const defaultPipelineRunner = new PipelineRunner();
