import { VideoThemeId } from './media.js';

export type ModuleCategory = 'control' | 'script' | 'voice' | 'media' | 'editor';

export type NodeTypeId =
  | 'control.start'
  | 'control.end'
  | 'control.condition'
  | 'control.iterator'
  | 'script.ai-gen'
  | 'script.editor'
  | 'voice.tts'
  | 'media.ai-image'
  | 'media.ai-video'
  | 'media.asset-inspect'
  | 'media.asset-workshop'
  | 'editor.storyboard-plan'
  | 'editor.storyboard-edit'
  | 'editor.video-render';

export type PortValueType =
  | 'string'
  | 'number'
  | 'boolean'
  | 'json'
  | 'array'
  | 'script'
  | 'audio_timeline'
  | 'asset_ref'
  | 'asset_list'
  | 'edit_plan'
  | 'video_output'
  | 'any';

export interface NodePortDefinition {
  key: string;
  label: string;
  labelEn: string;
  type: PortValueType;
  required?: boolean;
  description?: string;
  multiple?: boolean;
}

export type NodeConfigFieldType =
  | 'text'
  | 'textarea'
  | 'number'
  | 'select'
  | 'boolean'
  | 'json'
  | 'string-array'
  | 'condition-rules'
  | 'start-variables'
  | 'end-outputs';

export interface NodeConfigFieldOption {
  value: string;
  label: string;
  labelEn?: string;
}

export interface NodeConfigField {
  key: string;
  label: string;
  labelEn: string;
  type: NodeConfigFieldType;
  defaultValue?: unknown;
  placeholder?: string;
  description?: string;
  options?: NodeConfigFieldOption[];
  min?: number;
  max?: number;
  step?: number;
  supportsVariables?: boolean;
}

export type WorkbenchKind = 'script' | 'voice' | 'assets' | 'storyboard' | 'render';

export interface NodeModuleMeta {
  type: NodeTypeId;
  category: ModuleCategory;
  title: string;
  titleEn: string;
  description: string;
  descriptionEn: string;
  icon: string;
  accentColor: string;
  isContainer?: boolean;
  workbench?: WorkbenchKind;
  defaultReviewBreakpoint?: {
    pauseBefore?: boolean;
    pauseAfter?: boolean;
  };
  inputs: NodePortDefinition[];
  outputs: NodePortDefinition[];
  configFields: NodeConfigField[];
  defaultConfig: Record<string, unknown>;
}

export interface ConditionRule {
  id: string;
  label?: string;
  leftExpr: string;
  operator:
    | 'eq'
    | 'neq'
    | 'contains'
    | 'not_contains'
    | 'gt'
    | 'gte'
    | 'lt'
    | 'lte'
    | 'is_empty'
    | 'is_not_empty'
    | 'truthy';
  rightValue?: string;
  handle: string;
}

export interface StartInputVarDef {
  key: string;
  label: string;
  type: 'string' | 'number' | 'boolean' | 'json';
  defaultValue?: unknown;
  /** Optional cross-pipeline artifact expression e.g. `{{pipeline.default.script}}` */
  pipelineRef?: string;
}

export interface EndOutputMapping {
  key: string;
  label: string;
  valueExpr: string;
}

export interface NodeReviewBreakpoint {
  pauseBefore?: boolean;
  pauseAfter?: boolean;
  note?: string;
}

export interface PipelineNode {
  id: string;
  type: NodeTypeId;
  label: string;
  position: { x: number; y: number };
  size?: { width: number; height: number };
  /** Parent Iterator container node id when nested inside a Sub-flow Group */
  parentId?: string;
  config: Record<string, unknown>;
  /** Explicit port-to-expression bindings, e.g. `{ script: "{{script_editor.script}}" }` */
  inputs?: Record<string, string>;
  reviewBreakpoint?: NodeReviewBreakpoint;
  disabled?: boolean;
}

export interface PipelineEdge {
  id: string;
  source: string;
  sourceHandle?: string;
  target: string;
  targetHandle?: string;
  label?: string;
}

export interface PipelineGraph {
  id: string;
  name: string;
  description?: string;
  version: string;
  sourceTemplateId?: string;
  createdAt: string;
  updatedAt: string;
  viewport?: { x: number; y: number; zoom: number };
  nodes: PipelineNode[];
  edges: PipelineEdge[];
}

export type NodeRunStatus =
  | 'idle'
  | 'queued'
  | 'running'
  | 'waiting_review'
  | 'succeeded'
  | 'failed'
  | 'skipped'
  | 'cancelled';

export interface NodeRuntimeState {
  nodeId: string;
  status: NodeRunStatus;
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
  progress?: number;
  message?: string;
  pausePhase?: 'before' | 'after';
  inputs?: Record<string, unknown>;
  outputs?: Record<string, unknown>;
  error?: string;
  iterationStats?: {
    total: number;
    completed: number;
    failed: number;
  };
}

export type PipelineRunStatus =
  | 'idle'
  | 'queued'
  | 'running'
  | 'waiting_review'
  | 'succeeded'
  | 'failed'
  | 'cancelled';

export interface PipelineRunLogEntry {
  timestamp: string;
  nodeId?: string;
  level: 'info' | 'warn' | 'error' | 'success';
  stage: string;
  progress?: number;
  message: string;
}

export interface PipelineState {
  pipelineId: string;
  updatedAt: string;
  lastRunId?: string;
  activeRunId?: string;
  status: PipelineRunStatus;
  pausedNodeId?: string;
  pausePhase?: 'before' | 'after';
  nodeStates: Record<string, NodeRuntimeState>;
  finalOutputs?: Record<string, unknown>;
}

export interface PipelineRunRecord {
  runId: string;
  projectSlug: string;
  pipelineId: string;
  mode: 'full' | 'single-node' | 'from-node';
  targetNodeId?: string;
  status: Exclude<PipelineRunStatus, 'idle'>;
  pausedNodeId?: string;
  pausePhase?: 'before' | 'after';
  startedAt: string;
  updatedAt: string;
  completedAt?: string;
  durationMs?: number;
  triggerInputs?: Record<string, unknown>;
  /** Tracks which node review breakpoints have already been approved during this run */
  approvedReviews?: Record<string, { before?: boolean; after?: boolean }>;
  nodeStates: Record<string, NodeRuntimeState>;
  finalOutputs?: Record<string, unknown>;
  error?: string;
  logs: PipelineRunLogEntry[];
}

export interface PipelineRunEvent {
  type:
    | 'run-started'
    | 'node-started'
    | 'node-progress'
    | 'node-waiting-review'
    | 'node-succeeded'
    | 'node-failed'
    | 'node-skipped'
    | 'run-completed'
    | 'run-failed'
    | 'run-cancelled';
  projectSlug: string;
  pipelineId: string;
  runId: string;
  nodeId?: string;
  status?: NodeRunStatus | PipelineRunStatus;
  progress?: number;
  stage?: string;
  message: string;
  level?: 'info' | 'warn' | 'error' | 'success';
  pausePhase?: 'before' | 'after';
  outputs?: Record<string, unknown>;
  timestamp: string;
}

export interface GraphValidationIssue {
  severity: 'error' | 'warning';
  code: string;
  nodeId?: string;
  edgeId?: string;
  message: string;
  suggestion?: string;
}

export interface GraphValidationResult {
  valid: boolean;
  errors: GraphValidationIssue[];
  warnings: GraphValidationIssue[];
  topologicalOrder: string[];
  referencedPipelines: string[];
}

export interface PipelineTemplate {
  id: string;
  name: string;
  nameEn: string;
  description: string;
  descriptionEn: string;
  category: 'official' | 'custom';
  tags: string[];
  icon: string;
  version: string;
  createdAt: string;
  updatedAt: string;
  graph: Omit<PipelineGraph, 'id' | 'createdAt' | 'updatedAt'>;
}

export interface PipelineDslDocument {
  schemaVersion: 'coodance-pipeline/v2';
  exportedAt: string;
  meta: {
    name: string;
    nameEn?: string;
    description?: string;
    descriptionEn?: string;
    tags?: string[];
    icon?: string;
    version?: string;
  };
  graph: Omit<PipelineGraph, 'id' | 'createdAt' | 'updatedAt'>;
}

export interface ProjectPipelineIndexEntry {
  id: string;
  name: string;
  description?: string;
  sourceTemplateId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectManifest {
  schemaVersion: 2;
  slug: string;
  title: string;
  description?: string;
  defaultTheme: VideoThemeId;
  defaultPipelineId: string;
  createdAt: string;
  updatedAt: string;
  pipelines: ProjectPipelineIndexEntry[];
}

export interface PipelineSummary {
  id: string;
  name: string;
  description?: string;
  sourceTemplateId?: string;
  nodeCount: number;
  edgeCount: number;
  status: PipelineRunStatus;
  activeRunId?: string;
  pausedNodeId?: string;
  updatedAt: string;
  hasScript: boolean;
  hasVoiceover: boolean;
  hasTimeline: boolean;
  hasEditPlan: boolean;
  hasRenderedVideo: boolean;
  durationSec: number;
  sceneCount: number;
  latestRenderFile?: string;
}

export interface ProjectSummary {
  slug: string;
  title: string;
  description?: string;
  path: string;
  updatedAt: string;
  schemaVersion: 2;
  defaultPipelineId: string;
  pipelineCount: number;
  pipelines: PipelineSummary[];
  /** Convenience rollups from default pipeline & shared assets */
  hasScript: boolean;
  hasVoiceover: boolean;
  hasTimeline: boolean;
  hasAssetsManifest: boolean;
  hasEditPlan: boolean;
  hasRenderedVideo: boolean;
  durationSec: number;
  sceneCount: number;
  assetCount: number;
  snapshotCount: number;
  latestRenderFile?: string;
}
