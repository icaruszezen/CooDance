import type { AudioTimeline, EditPlan } from '@coodance/remotion';

export type ModuleCategoryDto = 'control' | 'script' | 'voice' | 'media' | 'editor';

export type NodeTypeIdDto =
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

export type WorkbenchKindDto = 'script' | 'voice' | 'assets' | 'storyboard' | 'render';

export interface NodePortDefinitionDto {
  key: string;
  label: string;
  labelEn: string;
  type: string;
  required?: boolean;
  description?: string;
}

export interface NodeConfigFieldDto {
  key: string;
  label: string;
  labelEn: string;
  type:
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
  defaultValue?: unknown;
  placeholder?: string;
  description?: string;
  options?: Array<{ value: string; label: string; labelEn?: string }>;
  min?: number;
  max?: number;
  step?: number;
  supportsVariables?: boolean;
}

export interface ModuleCategoryMetaDto {
  id: ModuleCategoryDto;
  title: string;
  titleEn: string;
  description: string;
  accentColor: string;
}

export interface NodeModuleMetaDto {
  type: NodeTypeIdDto;
  category: ModuleCategoryDto;
  title: string;
  titleEn: string;
  description: string;
  descriptionEn: string;
  icon: string;
  accentColor: string;
  isContainer?: boolean;
  workbench?: WorkbenchKindDto;
  defaultReviewBreakpoint?: { pauseBefore?: boolean; pauseAfter?: boolean };
  inputs: NodePortDefinitionDto[];
  outputs: NodePortDefinitionDto[];
  configFields: NodeConfigFieldDto[];
  defaultConfig: Record<string, unknown>;
}

export interface PipelineNodeDto {
  id: string;
  type: NodeTypeIdDto;
  label: string;
  position: { x: number; y: number };
  size?: { width: number; height: number };
  parentId?: string;
  config: Record<string, unknown>;
  inputs?: Record<string, string>;
  reviewBreakpoint?: {
    pauseBefore?: boolean;
    pauseAfter?: boolean;
    note?: string;
  };
  disabled?: boolean;
}

export interface PipelineEdgeDto {
  id: string;
  source: string;
  sourceHandle?: string;
  target: string;
  targetHandle?: string;
  label?: string;
}

export interface PipelineGraphDto {
  id: string;
  name: string;
  description?: string;
  version: string;
  sourceTemplateId?: string;
  createdAt: string;
  updatedAt: string;
  viewport?: { x: number; y: number; zoom: number };
  nodes: PipelineNodeDto[];
  edges: PipelineEdgeDto[];
}

export type NodeRunStatusDto =
  | 'idle'
  | 'queued'
  | 'running'
  | 'waiting_review'
  | 'succeeded'
  | 'failed'
  | 'skipped'
  | 'cancelled';

export interface NodeRuntimeStateDto {
  nodeId: string;
  status: NodeRunStatusDto;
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

export type PipelineRunStatusDto =
  | 'idle'
  | 'queued'
  | 'running'
  | 'waiting_review'
  | 'succeeded'
  | 'failed'
  | 'cancelled';

export interface PipelineRunLogEntryDto {
  timestamp: string;
  nodeId?: string;
  level: 'info' | 'warn' | 'error' | 'success';
  stage: string;
  progress?: number;
  message: string;
}

export interface PipelineStateDto {
  pipelineId: string;
  updatedAt: string;
  lastRunId?: string;
  activeRunId?: string;
  status: PipelineRunStatusDto;
  pausedNodeId?: string;
  pausePhase?: 'before' | 'after';
  nodeStates: Record<string, NodeRuntimeStateDto>;
  finalOutputs?: Record<string, unknown>;
}

export interface PipelineRunRecordDto {
  runId: string;
  projectSlug: string;
  pipelineId: string;
  mode: 'full' | 'single-node' | 'from-node';
  targetNodeId?: string;
  status: Exclude<PipelineRunStatusDto, 'idle'>;
  pausedNodeId?: string;
  pausePhase?: 'before' | 'after';
  startedAt: string;
  updatedAt: string;
  completedAt?: string;
  durationMs?: number;
  triggerInputs?: Record<string, unknown>;
  nodeStates: Record<string, NodeRuntimeStateDto>;
  finalOutputs?: Record<string, unknown>;
  error?: string;
  logs: PipelineRunLogEntryDto[];
}

export interface PipelineRunEventDto {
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
  status?: NodeRunStatusDto | PipelineRunStatusDto;
  progress?: number;
  stage?: string;
  message: string;
  level?: 'info' | 'warn' | 'error' | 'success';
  pausePhase?: 'before' | 'after';
  outputs?: Record<string, unknown>;
  timestamp: string;
}

export interface GraphValidationIssueDto {
  severity: 'error' | 'warning';
  code: string;
  nodeId?: string;
  edgeId?: string;
  message: string;
  suggestion?: string;
}

export interface GraphValidationResultDto {
  valid: boolean;
  errors: GraphValidationIssueDto[];
  warnings: GraphValidationIssueDto[];
  topologicalOrder: string[];
  referencedPipelines: string[];
}

export interface PipelineTemplateDto {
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
  graph: Omit<PipelineGraphDto, 'id' | 'createdAt' | 'updatedAt'>;
}

export interface PipelineSummaryDto {
  id: string;
  name: string;
  description?: string;
  sourceTemplateId?: string;
  nodeCount: number;
  edgeCount: number;
  status: PipelineRunStatusDto;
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

export interface ProjectSummaryDto {
  slug: string;
  title: string;
  description?: string;
  path: string;
  updatedAt: string;
  schemaVersion?: number;
  defaultPipelineId: string;
  pipelineCount: number;
  pipelines: PipelineSummaryDto[];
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

export interface AssetThumbDto {
  timeSec: number;
  relativePath: string;
}

export interface AssetManifestItemDto {
  id: string;
  name: string;
  relativePath: string;
  kind: 'video' | 'image' | 'audio' | 'lottie' | 'logo' | 'other';
  sizeBytes: number;
  modifiedAt: string;
  width?: number;
  height?: number;
  fps?: number;
  durationSec?: number;
  codec?: string;
  audioCodec?: string;
  thumbs?: AssetThumbDto[];
}

export interface AssetsManifestDto {
  version: string;
  scannedAt: string;
  projectSlug: string;
  assets: AssetManifestItemDto[];
}

export interface SnapshotEntryDto {
  tag: string;
  commit: string;
  date: string;
  message: string;
  filesChanged?: number;
}

export interface RenderFileDto {
  name: string;
  relativePath: string;
  sizeBytes: number;
  modifiedAt: string;
}

export interface AudioTimelineFullDto extends AudioTimeline {
  sentences: Array<{
    id: number;
    text: string;
    note?: string;
    hash: string;
    cached: boolean;
    startSec: number;
    endSec: number;
    durationSec: number;
    rawDurationSec: number;
    trimmedMs: number;
    pauseAfterMs: number;
  }>;
}

export interface ProjectWorkspaceDto {
  summary: ProjectSummaryDto;
  pipelineId: string;
  pipelineSummary?: PipelineSummaryDto;
  graph?: PipelineGraphDto;
  state?: PipelineStateDto;
  runs?: PipelineRunRecordDto[];
  validation?: GraphValidationResultDto;
  script: string;
  editPlan: EditPlan | null;
  editPlanRaw: string;
  timeline: AudioTimelineFullDto | null;
  manifest: AssetsManifestDto | null;
  subtitlesSrt: string;
  snapshots: SnapshotEntryDto[];
  renders: RenderFileDto[];
}

export interface PipelineWorkspaceApiResponseDto {
  projectSummary: ProjectSummaryDto;
  summary: PipelineSummaryDto;
  graph: PipelineGraphDto;
  state: PipelineStateDto;
  runs: PipelineRunRecordDto[];
  script: string;
  editPlan: EditPlan | null;
  editPlanRaw: string;
  timeline: AudioTimelineFullDto | null;
  subtitlesSrt: string;
  renders: RenderFileDto[];
  manifest: AssetsManifestDto | null;
  snapshots: SnapshotEntryDto[];
  validation: GraphValidationResultDto;
}

export type UpdateMirrorMode = 'auto' | 'cn-only' | 'custom' | 'direct';
export type UpdateInstallKind = 'nsis' | 'portable-zip' | 'dmg' | 'appimage' | 'web';

export interface AppUpdateSettingsDto {
  autoCheck: boolean;
  autoDownload: boolean;
  includePrerelease: boolean;
  mirrorMode: UpdateMirrorMode;
  customMirrorPrefix: string;
  skippedVersion: string;
  lastCheckedAt?: string;
}

export interface UpdateMirrorNodeDto {
  id: string;
  label: string;
  region: 'cn' | 'hk' | 'custom' | 'direct';
  prefix: string;
}

export interface UpdateAssetInfoDto {
  name: string;
  size: number;
  sha256?: string;
  downloadUrl: string;
  platform?: 'win32' | 'darwin' | 'linux';
  arch?: 'x64' | 'arm64';
  installKind?: Exclude<UpdateInstallKind, 'web'>;
}

export interface UpdateRuntimeTargetDto {
  isDesktop: boolean;
  platform: string;
  arch: string;
  installKind: UpdateInstallKind;
  currentVersion: string;
}

export interface UpdateCheckResultDto {
  currentVersion: string;
  latestVersion: string;
  latestTag: string;
  releaseName: string;
  updateAvailable: boolean;
  isPrerelease: boolean;
  isSkipped: boolean;
  publishedAt: string;
  releaseUrl: string;
  releaseNotes: string;
  sourceNode: {
    id: string;
    label: string;
    region: UpdateMirrorNodeDto['region'];
  };
  manifestSource: 'update-manifest' | 'releases-atom' | 'github-api' | 'custom-manifest';
  matchedAsset: UpdateAssetInfoDto | null;
  allAssets: UpdateAssetInfoDto[];
  checkedAt: string;
  target: UpdateRuntimeTargetDto;
}

export interface UpdateMirrorTestResultDto {
  id: string;
  label: string;
  region: UpdateMirrorNodeDto['region'];
  prefix: string;
  ok: boolean;
  latencyMs: number | null;
  statusCode?: number;
  error?: string;
}

export type DesktopUpdatePhase =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'ready'
  | 'installing'
  | 'error';

export interface DesktopUpdateDownloadStateDto {
  assetName: string;
  totalBytes: number;
  downloadedBytes: number;
  percent: number;
  speedBytesPerSec: number;
  etaSec: number | null;
  activeMirrorId: string;
  activeMirrorLabel: string;
  attempt: number;
  maxAttempts: number;
  resumed: boolean;
  filePath?: string;
  verifiedSha256?: string;
}

export interface DesktopUpdateStatusDto {
  phase: DesktopUpdatePhase;
  currentVersion: string;
  target: UpdateRuntimeTargetDto;
  checkResult: UpdateCheckResultDto | null;
  download: DesktopUpdateDownloadStateDto | null;
  error: string | null;
  lastCheckedAt: string | null;
}

export interface DesktopInstallActionResultDto {
  ok: boolean;
  action: 'launched-nsis' | 'revealed-portable-zip' | 'opened-dmg' | 'revealed-appimage';
  filePath: string;
  message: string;
  canQuitNow?: boolean;
}

export interface SettingsDto {
  workspaceDir: string;
  language: 'zh-CN' | 'en-US';
  uiTheme: 'dark' | 'light';
  tts: {
    defaultProvider: 'doubao' | 'edge' | 'local';
    defaultSpeed: number;
    silenceThresholdDb: number;
    maxInternalPauseMs: number;
    paragraphPauseMs: number;
    sentencePauseMs: number;
    doubao: {
      appId: string;
      accessToken: string;
      resourceId: string;
      voiceType: string;
      endpoint: string;
    };
    edge: {
      voice: string;
    };
  };
  ai: {
    enabled: boolean;
    baseUrl: string;
    apiKey: string;
    model: string;
    defaultProfileId?: string;
    profiles?: Array<{
      id: string;
      name: string;
      baseUrl: string;
      apiKey: string;
      model: string;
    }>;
  };
  aiMedia?: {
    image: {
      defaultAdapter: 'openai-compatible' | 'volc-ark' | 'local-fallback';
      openai: { baseUrl: string; apiKey: string; model: string };
      volcArk: { baseUrl: string; apiKey: string; model: string };
    };
    video: {
      defaultAdapter: 'volc-ark' | 'generic-async-rest' | 'local-fallback';
      volcArk: { baseUrl: string; apiKey: string; model: string };
      genericRest: {
        submitUrl: string;
        statusUrlTemplate: string;
        apiKey: string;
        model: string;
        taskIdPath: string;
        statusPath: string;
        videoUrlPath: string;
        doneStatusValue: string;
        failedStatusValue: string;
      };
    };
  };
  ffmpeg: {
    ffmpegPath: string;
    ffprobePath: string;
  };
  security: {
    webAccessToken: string;
  };
  mcp: {
    enabled: boolean;
    fixedPortEnabled: boolean;
    fixedPort: number;
    autoSnapshotOnAgentWrite: boolean;
    allowPaidTtsFromAgent: boolean;
    allowPaidAiMediaFromAgent?: boolean;
  };
  pipeline?: {
    maxConcurrentPipelines: number;
    maxConcurrentRenders: number;
    defaultTheme: 'obsidian-studio' | 'ivory-editorial' | 'cyber-emerald';
  };
  update: AppUpdateSettingsDto;
  secretsStatus?: {
    hasDoubaoToken: boolean;
    hasAiKey: boolean;
    hasOpenAiImageKey?: boolean;
    hasVolcArkImageKey?: boolean;
    hasVolcArkVideoKey?: boolean;
    hasGenericVideoKey?: boolean;
    hasWebAccessToken: boolean;
  };
}

export interface EditPlanValidationIssueDto {
  severity: 'error' | 'warning';
  code: string;
  path: string;
  message: string;
  suggestion?: string;
}

export interface EditPlanValidationResultDto {
  valid: boolean;
  errors: EditPlanValidationIssueDto[];
  warnings: EditPlanValidationIssueDto[];
  summary: {
    sceneCount: number;
    overlayCount: number;
    sfxCount: number;
    chapterCount: number;
    planDurationSec: number;
    audioDurationSec: number | null;
    referencedAssets: string[];
    missingAssets: string[];
  };
}

export type AgentClientId =
  | 'cursor'
  | 'claude-code'
  | 'claude-desktop'
  | 'antigravity'
  | 'cherry-studio';

export type AgentTransportMode = 'http' | 'stdio';

export interface AgentClientStatusDto {
  id: AgentClientId;
  name: string;
  description: string;
  recommendedTransport: AgentTransportMode;
  supportsHttp: boolean;
  supportsStdio: boolean;
  supportsSkillDir: boolean;
  configPath: string | null;
  skillInstallDir: string | null;
  clientDetected: boolean;
  mcpInstalled: boolean;
  mcpInstalledMode?: AgentTransportMode | 'unknown';
  skillInstalled: boolean;
  canAutoInstall: boolean;
}

export interface AgentIntegrationInfoDto {
  mcpEnabled: boolean;
  httpEndpointUrl: string;
  authRequired: boolean;
  isDesktop: boolean;
  platform: string;
  fixedPortRequested: number | null;
  actualPort: number;
  portFallbackReason?: string;
  workspaceDir: string;
  configDir: string;
  stdioCommand: string;
  stdioArgs: string[];
  stdioEnv: Record<string, string>;
  stdioRuntimeLabel: string;
  stdioAvailable: boolean;
  skillDir: string | null;
  skillFiles: Array<{ relativePath: string; sizeBytes: number }>;
  clients: AgentClientStatusDto[];
  snippets: {
    cursorHttp: string;
    cursorStdio: string;
    claudeCodeHttp: string;
    claudeCodeStdio: string;
    claudeDesktopStdio: string;
    claudeDesktopHttp: string;
    genericHttp: string;
    genericStdio: string;
  };
  guardrails: {
    fixedPortEnabled: boolean;
    fixedPort: number;
    autoSnapshotOnAgentWrite: boolean;
    allowPaidTtsFromAgent: boolean;
    allowPaidAiMediaFromAgent?: boolean;
  };
}

export interface McpCatalogItemDto {
  name: string;
  stage: string;
  title: string;
  description: string;
  guardrail?: string;
}

export interface McpResourceItemDto {
  uri: string;
  name: string;
  description: string;
}

export interface AgentInfoResponseDto {
  info: AgentIntegrationInfoDto;
  activeMcpSessions: number;
  toolsCatalog: McpCatalogItemDto[];
  resourcesCatalog: McpResourceItemDto[];
}

export interface InstallAgentResultDto {
  ok: boolean;
  dryRun: boolean;
  clientId: AgentClientId;
  transport: AgentTransportMode;
  mcpUpdated: boolean;
  skillUpdated: boolean;
  configPath: string | null;
  backupPath?: string;
  skillPath?: string;
  previewConfigJson?: string;
  message: string;
  warnings: string[];
}

export interface SkillFileDto {
  relativePath: string;
  content: string;
  sizeBytes: number;
}

export interface FfmpegHealthDto {
  ok: boolean;
  source: string;
  ffmpegPath: string;
  ffprobePath: string;
  ffmpegVersion?: string;
  error?: string;
}

export interface ProgressEventDto {
  jobId: string;
  projectSlug: string;
  pipelineId?: string;
  runId?: string;
  nodeId?: string;
  kind: 'tts' | 'inspect' | 'render' | 'ai' | 'tool' | 'pipeline';
  stage: string;
  progress: number;
  message: string;
  level?: 'info' | 'warn' | 'error' | 'success';
  timestamp: string;
}

export interface DesktopWindowStateDto {
  isMaximized: boolean;
  isFullScreen: boolean;
  isFocused: boolean;
  appVersion: string;
}

export type DesktopEditAction = 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll';
export type DesktopViewAction =
  | 'reload'
  | 'forceReload'
  | 'toggleDevTools'
  | 'resetZoom'
  | 'zoomIn'
  | 'zoomOut'
  | 'toggleFullScreen';

export interface DesktopBridge {
  isDesktop: boolean;
  platform: string;
  arch?: string;
  customTitleBar?: boolean;
  selectDirectory: () => Promise<string | null>;
  revealPath: (targetPath: string) => Promise<void>;
  openExternal: (url: string) => Promise<void>;
  windowMinimize?: () => Promise<void>;
  windowToggleMaximize?: () => Promise<DesktopWindowStateDto>;
  windowToggleFullscreen?: () => Promise<DesktopWindowStateDto>;
  windowClose?: () => Promise<void>;
  getWindowState?: () => Promise<DesktopWindowStateDto>;
  onWindowStateChange?: (listener: (state: DesktopWindowStateDto) => void) => () => void;
  setThemeBackground?: (theme: 'dark' | 'light') => Promise<void>;
  executeEditAction?: (action: DesktopEditAction) => Promise<void>;
  executeViewAction?: (action: DesktopViewAction) => Promise<{
    zoomPercent: number;
    state: DesktopWindowStateDto;
  }>;
  getZoomPercent?: () => Promise<number>;
  onZoomChange?: (listener: (zoomPercent: number) => void) => () => void;
  getUpdateState?: () => Promise<DesktopUpdateStatusDto>;
  checkForUpdates?: (opts?: {
    manual?: boolean;
    mirrorMode?: UpdateMirrorMode;
    customMirrorPrefix?: string;
    includePrerelease?: boolean;
  }) => Promise<DesktopUpdateStatusDto>;
  startUpdateDownload?: () => Promise<DesktopUpdateStatusDto>;
  cancelUpdateDownload?: () => Promise<DesktopUpdateStatusDto>;
  installUpdate?: () => Promise<DesktopInstallActionResultDto>;
  quitForUpdateInstall?: () => Promise<void>;
  skipUpdateVersion?: (version: string) => Promise<DesktopUpdateStatusDto>;
  testUpdateMirrors?: (draft?: {
    mirrorMode?: UpdateMirrorMode;
    customMirrorPrefix?: string;
  }) => Promise<UpdateMirrorTestResultDto[]>;
  revealDownloadedUpdate?: () => Promise<void>;
  onUpdateStatusChange?: (listener: (status: DesktopUpdateStatusDto) => void) => () => void;
  onOpenUpdateModal?: (listener: () => void) => () => void;
}

declare global {
  interface Window {
    coodanceDesktop?: DesktopBridge;
  }
}

function getStoredToken(): string {
  return localStorage.getItem('coodance_access_token') || '';
}

export function setStoredToken(token: string): void {
  if (token) {
    localStorage.setItem('coodance_access_token', token);
  } else {
    localStorage.removeItem('coodance_access_token');
  }
}

export async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getStoredToken();
  const headers = new Headers(init.headers);
  if (!(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const res = await fetch(path, { ...init, headers });
  if (!res.ok) {
    let errMsg = `HTTP ${res.status}`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) errMsg = data.error;
    } catch {
      // ignore
    }
    throw new Error(errMsg);
  }
  return res.json() as Promise<T>;
}

export function projectFileUrl(slug: string, relativePath: string, download = false): string {
  const clean = relativePath
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .map((s) => encodeURIComponent(s))
    .join('/');
  const params = new URLSearchParams();
  const token = getStoredToken();
  if (token) params.set('token', token);
  if (download) params.set('download', '1');
  const q = params.toString();
  return `/api/projects/${encodeURIComponent(slug)}/files/${clean}${q ? `?${q}` : ''}`;
}

export function skillZipDownloadUrl(): string {
  const token = getStoredToken();
  return `/api/agent/skill.zip${token ? `?token=${encodeURIComponent(token)}` : ''}`;
}

export function connectStudioWs(
  onProgress: (ev: ProgressEventDto) => void,
  onFileChanged: (ev: {
    projectSlug: string;
    pipelineId?: string;
    relativePath: string;
    event: string;
  }) => void,
  onPipelineEvent?: (ev: PipelineRunEventDto) => void,
): () => void {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const token = getStoredToken();
  const wsUrl = `${proto}//${window.location.host}/ws${token ? `?token=${encodeURIComponent(token)}` : ''}`;

  let ws: WebSocket | null = null;
  let closed = false;
  let retryTimer: number | null = null;

  const connect = () => {
    if (closed) return;
    ws = new WebSocket(wsUrl);
    ws.onmessage = (e) => {
      try {
        const msg = JSON.parse(String(e.data));
        if (msg.type === 'progress' && msg.payload) {
          onProgress(msg.payload);
        } else if (msg.type === 'pipeline-event' && msg.payload) {
          onPipelineEvent?.(msg.payload);
        } else if (msg.type === 'file-changed' && msg.payload) {
          onFileChanged(msg.payload);
        }
      } catch {
        // ignore malformed frames
      }
    };
    ws.onclose = () => {
      if (!closed) {
        retryTimer = window.setTimeout(connect, 2500);
      }
    };
  };

  connect();

  return () => {
    closed = true;
    if (retryTimer) window.clearTimeout(retryTimer);
    ws?.close();
  };
}
