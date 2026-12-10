import { TtsProviderId, VideoThemeId } from './media.js';

export type UpdateMirrorMode = 'auto' | 'cn-only' | 'custom' | 'direct';

export type UpdateInstallKind = 'nsis' | 'portable-zip' | 'dmg' | 'appimage' | 'web';

export interface AppUpdateSettings {
  autoCheck: boolean;
  autoDownload: boolean;
  includePrerelease: boolean;
  mirrorMode: UpdateMirrorMode;
  customMirrorPrefix: string;
  skippedVersion: string;
  lastCheckedAt?: string;
}

export interface UpdateMirrorNode {
  id: string;
  label: string;
  region: 'cn' | 'hk' | 'custom' | 'direct';
  prefix: string;
}

export interface UpdateAssetInfo {
  name: string;
  size: number;
  sha256?: string;
  downloadUrl: string;
  platform?: 'win32' | 'darwin' | 'linux';
  arch?: 'x64' | 'arm64';
  installKind?: Exclude<UpdateInstallKind, 'web'>;
}

export interface UpdateManifest {
  schemaVersion: 1;
  repo: string;
  version: string;
  tag: string;
  name: string;
  publishedAt: string;
  prerelease: boolean;
  releaseUrl: string;
  releaseNotes: string;
  assets: UpdateAssetInfo[];
}

export interface UpdateRuntimeTarget {
  isDesktop: boolean;
  platform: NodeJS.Platform;
  arch: string;
  installKind: UpdateInstallKind;
  currentVersion: string;
}

export interface UpdateCheckResult {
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
    region: UpdateMirrorNode['region'];
  };
  manifestSource: 'update-manifest' | 'releases-atom' | 'github-api' | 'custom-manifest';
  matchedAsset: UpdateAssetInfo | null;
  allAssets: UpdateAssetInfo[];
  checkedAt: string;
  target: UpdateRuntimeTarget;
}

export interface UpdateMirrorTestResult {
  id: string;
  label: string;
  region: UpdateMirrorNode['region'];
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

export interface DesktopUpdateDownloadState {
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

export interface DesktopUpdateStatus {
  phase: DesktopUpdatePhase;
  currentVersion: string;
  target: UpdateRuntimeTarget;
  checkResult: UpdateCheckResult | null;
  download: DesktopUpdateDownloadState | null;
  error: string | null;
  lastCheckedAt: string | null;
}

export interface DesktopInstallActionResult {
  ok: boolean;
  action: 'launched-nsis' | 'revealed-portable-zip' | 'opened-dmg' | 'revealed-appimage';
  filePath: string;
  message: string;
  canQuitNow?: boolean;
}

export interface LlmProfileConfig {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
}

export type ImageProviderAdapterId = 'openai-compatible' | 'volc-ark' | 'local-fallback';
export type VideoProviderAdapterId = 'volc-ark' | 'generic-async-rest' | 'local-fallback';

export interface AiMediaSettings {
  image: {
    defaultAdapter: ImageProviderAdapterId;
    openai: {
      baseUrl: string;
      apiKey: string;
      model: string;
    };
    volcArk: {
      baseUrl: string;
      apiKey: string;
      model: string;
    };
  };
  video: {
    defaultAdapter: VideoProviderAdapterId;
    volcArk: {
      baseUrl: string;
      apiKey: string;
      model: string;
    };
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
}

export interface AppSettings {
  workspaceDir: string;
  language: 'zh-CN' | 'en-US';
  uiTheme: 'dark' | 'light';
  tts: {
    defaultProvider: TtsProviderId;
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
    profiles?: LlmProfileConfig[];
  };
  aiMedia: AiMediaSettings;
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
    allowPaidAiMediaFromAgent: boolean;
  };
  pipeline: {
    maxConcurrentPipelines: number;
    maxConcurrentRenders: number;
    defaultTheme: VideoThemeId;
  };
  update: AppUpdateSettings;
}

export interface ProgressEvent {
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

export type AgentClientId =
  | 'cursor'
  | 'claude-code'
  | 'claude-desktop'
  | 'antigravity'
  | 'cherry-studio';

export type AgentTransportMode = 'http' | 'stdio';

export interface AgentClientStatus {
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

export interface AgentIntegrationInfo {
  mcpEnabled: boolean;
  httpEndpointUrl: string;
  authRequired: boolean;
  isDesktop: boolean;
  platform: NodeJS.Platform;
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
  clients: AgentClientStatus[];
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
    allowPaidAiMediaFromAgent: boolean;
  };
}

export interface InstallAgentOptions {
  clientId: AgentClientId;
  transport: AgentTransportMode;
  installMcp?: boolean;
  installSkill?: boolean;
  dryRun?: boolean;
  httpEndpointUrl?: string;
  accessToken?: string;
}

export interface InstallAgentResult {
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
