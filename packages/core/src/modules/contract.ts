import {
  AppSettings,
  NodeModuleMeta,
  PipelineGraph,
  PipelineNode,
} from '../types/index.js';
import { PipelinePaths, ProjectPaths } from '../infra/paths.js';

export interface SubflowIterationResult {
  index: number;
  item: unknown;
  ok: boolean;
  outputs?: Record<string, unknown>;
  error?: string;
}

export interface SubflowExecutionOptions {
  parentNodeId: string;
  items: unknown[];
  concurrency: number;
  errorStrategy: 'fail-fast' | 'skip-failed';
  onItemComplete?: (stats: { total: number; completed: number; failed: number }) => void;
}

export interface NodeExecutionContext {
  projectSlug: string;
  pipelineId: string;
  runId: string;
  graph: PipelineGraph;
  node: PipelineNode;
  projectPaths: ProjectPaths;
  pipelinePaths: PipelinePaths;
  scopedPaths: ProjectPaths;
  settings: AppSettings;
  inputs: Record<string, unknown>;
  triggerInputs: Record<string, unknown>;
  fromAgent?: boolean;
  abortSignal: AbortSignal;
  /** Resolves a single `{{...}}` expression into its typed value */
  resolveExpression: (expr: string) => unknown;
  /** Interpolates all `{{...}}` placeholders inside a string template */
  interpolateText: (template: string) => string;
  /** Emits structured real-time progress for WS / run logs */
  emitProgress: (
    progress: number,
    message: string,
    stage?: string,
    level?: 'info' | 'warn' | 'error' | 'success',
  ) => void;
  /** Executes child sub-DAG inside a container node (Iterator) */
  executeSubflow?: (options: SubflowExecutionOptions) => Promise<SubflowIterationResult[]>;
}

export interface NodeExecutionResult {
  outputs: Record<string, unknown>;
  /** For branching nodes like Condition, specifies which sourceHandle(s) are activated */
  activeHandles?: string[];
  summary?: string;
  iterationStats?: {
    total: number;
    completed: number;
    failed: number;
  };
}

export interface NodeModuleDefinition {
  meta: NodeModuleMeta;
  execute: (ctx: NodeExecutionContext) => Promise<NodeExecutionResult>;
}
