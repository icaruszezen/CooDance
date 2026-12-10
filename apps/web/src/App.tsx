import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Group, Panel } from 'react-resizable-panels';
import { FolderOpen, Play, Radio, Workflow } from 'lucide-react';
import {
  DesktopInstallActionResultDto,
  DesktopUpdateStatusDto,
  DesktopWindowStateDto,
  FfmpegHealthDto,
  GraphValidationResultDto,
  ModuleCategoryMetaDto,
  NodeModuleMetaDto,
  PipelineGraphDto,
  PipelineRunEventDto,
  PipelineTemplateDto,
  PipelineWorkspaceApiResponseDto,
  ProgressEventDto,
  ProjectSummaryDto,
  ProjectWorkspaceDto,
  SettingsDto,
  UpdateCheckResultDto,
  UpdateMirrorMode,
  UpdateMirrorTestResultDto,
  WorkbenchKindDto,
  apiRequest,
  connectStudioWs,
  setStoredToken,
} from './api';
import { UiLang, t } from './i18n';
import { DesktopWindowControls, StageTab, StudioTitleBar } from './components/StudioTitleBar';
import { BrandMark } from './components/BrandMark';
import { ProjectSidebar } from './components/ProjectSidebar';
import { AssetInspectorView } from './components/AssetInspectorView';
import { RenderSnapshotsView } from './components/RenderSnapshotsView';
import { SettingsModal } from './components/SettingsModal';
import { AgentHubModal } from './components/AgentHubModal';
import { UpdateModal } from './components/UpdateModal';
import { PipelineCanvasView } from './components/pipeline/PipelineCanvasView';
import { shouldReloadWorkspaceForFileEvent } from './components/pipeline/canvasGuards';
import { TemplateGalleryModal } from './components/pipeline/TemplateGalleryModal';
import { NodeWorkbenchModal } from './components/pipeline/NodeWorkbenchModal';
import {
  Button,
  CommandPalette,
  ResizeHandle,
  StudioInput,
  StudioTooltipProvider,
  cn,
} from './components/ui';

const FALLBACK_UPDATE_SETTINGS: SettingsDto['update'] = {
  autoCheck: true,
  autoDownload: false,
  includePrerelease: false,
  mirrorMode: 'auto',
  customMirrorPrefix: '',
  skippedVersion: '',
};

export const App: React.FC = () => {
  const [lang, setLang] = useState<UiLang>('zh-CN');
  const [uiTheme, setUiTheme] = useState<'dark' | 'light'>('dark');
  const [activeTab, setActiveTab] = useState<StageTab>('pipeline');

  const [settings, setSettings] = useState<SettingsDto | null>(null);
  const [ffmpeg, setFfmpeg] = useState<FfmpegHealthDto | null>(null);
  const [workspaceDir, setWorkspaceDir] = useState('');
  const [projects, setProjects] = useState<ProjectSummaryDto[]>([]);
  const [categories, setCategories] = useState<ModuleCategoryMetaDto[]>([]);
  const [modules, setModules] = useState<NodeModuleMetaDto[]>([]);
  const [templates, setTemplates] = useState<PipelineTemplateDto[]>([]);

  const [activeSlug, setActiveSlug] = useState<string | null>(null);
  const [activePipelineId, setActivePipelineId] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState<ProjectWorkspaceDto | null>(null);

  const [authNeeded, setAuthNeeded] = useState(false);
  const [tokenInput, setTokenInput] = useState('');

  const [showSettings, setShowSettings] = useState(false);
  const [settingsFocusSection, setSettingsFocusSection] = useState<'general' | 'update'>('general');
  const [showAgentHub, setShowAgentHub] = useState(false);
  const [showTemplates, setShowTemplates] = useState(false);
  const [showUpdateModal, setShowUpdateModal] = useState(false);
  const [showCommandPalette, setShowCommandPalette] = useState(false);

  const [activeWorkbench, setActiveWorkbench] = useState<{
    nodeId: string;
    kind: WorkbenchKindDto;
    label: string;
  } | null>(null);

  const [busyDemo, setBusyDemo] = useState(false);
  const [liveProgress, setLiveProgress] = useState<ProgressEventDto | null>(null);
  const [renderLogs, setRenderLogs] = useState<ProgressEventDto[]>([]);
  const [pipelineEvents, setPipelineEvents] = useState<PipelineRunEventDto[]>([]);
  const [toast, setToast] = useState<{ msg: string; level: 'info' | 'success' | 'error' } | null>(
    null,
  );
  const [lastHotReload, setLastHotReload] = useState<string | null>(null);
  const [pendingTrimPick, setPendingTrimPick] = useState<{
    assetPath: string;
    trimStartSec: number;
  } | null>(null);

  const [windowState, setWindowState] = useState<DesktopWindowStateDto>({
    isMaximized: false,
    isFullScreen: false,
    isFocused: true,
    appVersion: '',
  });
  const [updateStatus, setUpdateStatus] = useState<DesktopUpdateStatusDto>({
    phase: 'idle',
    currentVersion: '2.0.0',
    target: {
      isDesktop: Boolean(window.coodanceDesktop?.isDesktop),
      platform: window.coodanceDesktop?.platform || 'web',
      arch: window.coodanceDesktop?.arch || 'x64',
      installKind: window.coodanceDesktop?.isDesktop ? 'nsis' : 'web',
      currentVersion: '2.0.0',
    },
    checkResult: null,
    download: null,
    error: null,
    lastCheckedAt: null,
  });

  const isDesktop = Boolean(window.coodanceDesktop?.isDesktop);

  const notify = useCallback((msg: string, level: 'info' | 'success' | 'error' = 'info') => {
    setToast({ msg, level });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 4200);
    return () => window.clearTimeout(id);
  }, [toast]);

  // Global Cmd+K / Ctrl+K shortcut for Command Palette
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShowCommandPalette((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', uiTheme);
    void window.coodanceDesktop?.setThemeBackground?.(uiTheme);
  }, [uiTheme]);

  useEffect(() => {
    const desktop = window.coodanceDesktop;
    if (!desktop?.isDesktop) return;
    let mounted = true;
    void desktop.getWindowState?.().then((state) => {
      if (mounted && state) setWindowState(state);
    });
    const unsub = desktop.onWindowStateChange?.((state) => {
      setWindowState(state);
    });
    return () => {
      mounted = false;
      unsub?.();
    };
  }, []);

  useEffect(() => {
    const desktop = window.coodanceDesktop;
    if (!desktop?.isDesktop) return;
    let mounted = true;
    void desktop.getUpdateState?.().then((st) => {
      if (mounted && st) setUpdateStatus(st);
    });
    const unsubStatus = desktop.onUpdateStatusChange?.((st) => setUpdateStatus(st));
    const unsubOpen = desktop.onOpenUpdateModal?.(() => setShowUpdateModal(true));
    return () => {
      mounted = false;
      unsubStatus?.();
      unsubOpen?.();
    };
  }, []);

  const handleCheckUpdates = useCallback(async (manual = true) => {
    const desktop = window.coodanceDesktop;
    if (desktop?.isDesktop && desktop.checkForUpdates) {
      const next = await desktop.checkForUpdates({ manual });
      if (next) setUpdateStatus(next);
      return;
    }

    setUpdateStatus((prev) => ({ ...prev, phase: 'checking', error: null }));
    try {
      const res = await apiRequest<{
        result: UpdateCheckResultDto;
        updateSettings: SettingsDto['update'];
      }>('/api/update/check', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setSettings((prev) => (prev ? { ...prev, update: res.updateSettings } : prev));
      setUpdateStatus((prev) => ({
        ...prev,
        phase: res.result.updateAvailable ? 'available' : 'up-to-date',
        currentVersion: res.result.currentVersion,
        target: res.result.target,
        checkResult: res.result,
        download: null,
        error: null,
        lastCheckedAt: res.result.checkedAt,
      }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setUpdateStatus((prev) => ({
        ...prev,
        phase: manual ? 'error' : prev.phase === 'checking' ? 'idle' : prev.phase,
        error: manual ? msg : prev.error,
      }));
    }
  }, []);

  const handleStartUpdateDownload = useCallback(async () => {
    const next = await window.coodanceDesktop?.startUpdateDownload?.();
    if (next) setUpdateStatus(next);
  }, []);

  const handleCancelUpdateDownload = useCallback(async () => {
    const next = await window.coodanceDesktop?.cancelUpdateDownload?.();
    if (next) setUpdateStatus(next);
    notify('已取消更新下载（已保留断点缓存）', 'info');
  }, [notify]);

  const handleInstallUpdate = useCallback(async (): Promise<DesktopInstallActionResultDto | null> => {
    const desktop = window.coodanceDesktop;
    if (!desktop?.installUpdate) return null;
    try {
      const res = await desktop.installUpdate();
      notify(res.message, 'success');
      return res;
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'error');
      return null;
    }
  }, [notify]);

  const handleQuitForInstall = useCallback(async () => {
    await window.coodanceDesktop?.quitForUpdateInstall?.();
  }, []);

  const handleSkipUpdateVersion = useCallback(
    async (version: string) => {
      const desktop = window.coodanceDesktop;
      if (desktop?.isDesktop && desktop.skipUpdateVersion) {
        const next = await desktop.skipUpdateVersion(version);
        if (next) setUpdateStatus(next);
      } else {
        const res = await apiRequest<{
          updateSettings: SettingsDto['update'];
          lastCheck: UpdateCheckResultDto | null;
        }>('/api/update/skip', {
          method: 'POST',
          body: JSON.stringify({ version }),
        });
        setSettings((prev) => (prev ? { ...prev, update: res.updateSettings } : prev));
        setUpdateStatus((prev) => ({
          ...prev,
          checkResult:
            res.lastCheck ||
            (prev.checkResult ? { ...prev.checkResult, isSkipped: Boolean(version) } : null),
        }));
      }
      notify(version ? `已跳过 v${version} 的更新提醒` : '已恢复版本更新提醒', 'info');
    },
    [notify],
  );

  const handleTestUpdateMirrors = useCallback(
    async (draft: {
      mirrorMode: UpdateMirrorMode;
      customMirrorPrefix: string;
    }): Promise<UpdateMirrorTestResultDto[]> => {
      const desktop = window.coodanceDesktop;
      if (desktop?.isDesktop && desktop.testUpdateMirrors) {
        return desktop.testUpdateMirrors(draft);
      }
      const res = await apiRequest<{ results: UpdateMirrorTestResultDto[] }>(
        '/api/update/test-mirrors',
        { method: 'POST', body: JSON.stringify(draft) },
      );
      return res.results;
    },
    [],
  );

  const handleRevealUpdateDownload = useCallback(async () => {
    await window.coodanceDesktop?.revealDownloadedUpdate?.();
  }, []);

  const loadTemplates = useCallback(async () => {
    try {
      const res = await apiRequest<{ templates: PipelineTemplateDto[] }>('/api/templates');
      setTemplates(res.templates);
    } catch {
      // non-fatal
    }
  }, []);

  const workspaceLoadSeqRef = useRef(0);

  const loadPipelineWorkspace = useCallback(async (slug: string, pipelineId: string) => {
    const reqSeq = ++workspaceLoadSeqRef.current;
    const data = await apiRequest<PipelineWorkspaceApiResponseDto>(
      `/api/projects/${encodeURIComponent(slug)}/pipelines/${encodeURIComponent(pipelineId)}`,
    );
    if (reqSeq !== workspaceLoadSeqRef.current) {
      return;
    }
    const assembled: ProjectWorkspaceDto = {
      summary: data.projectSummary,
      pipelineId: data.graph.id,
      pipelineSummary: data.summary,
      graph: data.graph,
      state: data.state,
      runs: data.runs,
      validation: data.validation,
      script: data.script,
      editPlan: data.editPlan,
      editPlanRaw: data.editPlanRaw,
      timeline: data.timeline,
      manifest: data.manifest,
      subtitlesSrt: data.subtitlesSrt,
      snapshots: data.snapshots,
      renders: data.renders,
    };
    setWorkspace(assembled);
    setProjects((prev) =>
      prev.map((p) => (p.slug === data.projectSummary.slug ? data.projectSummary : p)),
    );
  }, []);

  const loadAll = useCallback(
    async (preferSlug?: string, preferPipelineId?: string) => {
      try {
        const [setRes, projRes, catRes, tplRes] = await Promise.all([
          apiRequest<{ settings: SettingsDto; ffmpeg: FfmpegHealthDto }>('/api/settings'),
          apiRequest<{ workspaceDir: string; projects: ProjectSummaryDto[] }>('/api/projects'),
          apiRequest<{ categories: ModuleCategoryMetaDto[]; modules: NodeModuleMetaDto[] }>(
            '/api/modules/catalog',
          ),
          apiRequest<{ templates: PipelineTemplateDto[] }>('/api/templates'),
        ]);
        setAuthNeeded(false);
        setSettings(setRes.settings);
        setFfmpeg(setRes.ffmpeg);
        setLang(setRes.settings.language || 'zh-CN');
        setUiTheme(setRes.settings.uiTheme || 'dark');
        setWorkspaceDir(projRes.workspaceDir);
        setProjects(projRes.projects);
        setCategories(catRes.categories);
        setModules(catRes.modules);
        setTemplates(tplRes.templates);

        const nextProj =
          (preferSlug && projRes.projects.find((p) => p.slug === preferSlug)) ||
          (activeSlug && projRes.projects.find((p) => p.slug === activeSlug)) ||
          projRes.projects[0] ||
          null;

        if (nextProj) {
          const nextPid =
            (preferPipelineId &&
              nextProj.pipelines.some((pl) => pl.id === preferPipelineId) &&
              preferPipelineId) ||
            (nextProj.slug === activeSlug &&
              activePipelineId &&
              nextProj.pipelines.some((pl) => pl.id === activePipelineId) &&
              activePipelineId) ||
            nextProj.defaultPipelineId ||
            nextProj.pipelines[0]?.id ||
            'default';

          setActiveSlug(nextProj.slug);
          setActivePipelineId(nextPid);
          await loadPipelineWorkspace(nextProj.slug, nextPid);
        } else {
          setActiveSlug(null);
          setActivePipelineId(null);
          setWorkspace(null);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('Unauthorized') || msg.includes('401')) {
          setAuthNeeded(true);
        } else {
          notify(msg, 'error');
        }
      }
    },
    [activeSlug, activePipelineId, loadPipelineWorkspace, notify],
  );

  useEffect(() => {
    void loadAll();
  }, []);

  const activeSlugRef = useRef(activeSlug);
  const activePipelineIdRef = useRef(activePipelineId);
  useEffect(() => {
    activeSlugRef.current = activeSlug;
    activePipelineIdRef.current = activePipelineId;
  }, [activeSlug, activePipelineId]);

  // Real-time WebSocket subscriptions for multi-pipeline concurrent runs & file hot-reloads
  useEffect(() => {
    if (authNeeded) return;
    return connectStudioWs(
      (ev) => {
        setLiveProgress(ev);
        if (ev.kind === 'render') {
          setRenderLogs((prev) => [...prev.slice(-80), ev]);
        }
        if (ev.progress >= 1) {
          window.setTimeout(() => {
            setLiveProgress((curr) => (curr?.jobId === ev.jobId ? null : curr));
          }, 2600);
        }
      },
      (fileEv) => {
        const curSlug = activeSlugRef.current;
        const curPid = activePipelineIdRef.current;
        if (curPid && shouldReloadWorkspaceForFileEvent(fileEv, curSlug, curPid)) {
          setLastHotReload(`${fileEv.relativePath} · ${new Date().toLocaleTimeString()}`);
          void loadPipelineWorkspace(fileEv.projectSlug, curPid);
        }
      },
      (plEv) => {
        setPipelineEvents((prev) => [...prev.slice(-150), plEv]);

        // Update project sidebar pipeline live status badges across ALL concurrent pipelines
        setProjects((prev) =>
          prev.map((proj) => {
            if (proj.slug !== plEv.projectSlug) return proj;
            return {
              ...proj,
              pipelines: proj.pipelines.map((pl) => {
                if (pl.id !== plEv.pipelineId) return pl;
                let nextStatus = pl.status;
                let nextActiveRunId = pl.activeRunId;
                if (plEv.type === 'run-started' || plEv.type === 'node-started') {
                  nextStatus = 'running';
                  nextActiveRunId = plEv.runId;
                } else if (plEv.type === 'node-waiting-review') {
                  nextStatus = 'waiting_review';
                  nextActiveRunId = plEv.runId;
                } else if (plEv.type === 'run-completed') {
                  nextStatus = 'succeeded';
                  nextActiveRunId = undefined;
                } else if (plEv.type === 'run-failed') {
                  nextStatus = 'failed';
                  nextActiveRunId = undefined;
                } else if (plEv.type === 'run-cancelled') {
                  nextStatus = 'cancelled';
                  nextActiveRunId = undefined;
                }
                return { ...pl, status: nextStatus, activeRunId: nextActiveRunId };
              }),
            };
          }),
        );

        // Live node-level state patch on active canvas
        if (plEv.projectSlug === activeSlugRef.current && plEv.pipelineId === activePipelineIdRef.current) {
          setWorkspace((prev) => {
            if (!prev || !prev.state) return prev;
            const nextNodeStates = { ...prev.state.nodeStates };
            if (plEv.nodeId) {
              const currNode = nextNodeStates[plEv.nodeId] || {
                nodeId: plEv.nodeId,
                status: 'idle',
              };
              const nextError =
                plEv.type === 'node-failed'
                  ? plEv.message
                  : plEv.type === 'node-started' ||
                      plEv.type === 'node-succeeded' ||
                      plEv.type === 'node-skipped' ||
                      plEv.type === 'node-waiting-review'
                    ? undefined
                    : currNode.error;
              nextNodeStates[plEv.nodeId] = {
                ...currNode,
                status: (plEv.status as typeof currNode.status) || currNode.status,
                progress: plEv.progress ?? currNode.progress,
                message: plEv.message || currNode.message,
                error: nextError,
                pausePhase: plEv.pausePhase ?? (plEv.type === 'node-waiting-review' ? currNode.pausePhase : undefined),
                outputs: plEv.outputs ?? currNode.outputs,
              };
            }

            let nextPipelineStatus = prev.state.status;
            let nextPausedNode = prev.state.pausedNodeId;
            if (plEv.type === 'run-started') {
              nextPipelineStatus = 'running';
              nextPausedNode = undefined;
            } else if (plEv.type === 'node-waiting-review') {
              nextPipelineStatus = 'waiting_review';
              nextPausedNode = plEv.nodeId;
            } else if (plEv.type === 'run-completed') {
              nextPipelineStatus = 'succeeded';
              nextPausedNode = undefined;
            } else if (plEv.type === 'run-failed') {
              nextPipelineStatus = 'failed';
              nextPausedNode = undefined;
            } else if (plEv.type === 'run-cancelled') {
              nextPipelineStatus = 'cancelled';
              nextPausedNode = undefined;
            }

            return {
              ...prev,
              state: {
                ...prev.state,
                status: nextPipelineStatus,
                activeRunId:
                  nextPipelineStatus === 'running' || nextPipelineStatus === 'waiting_review'
                    ? plEv.runId
                    : undefined,
                lastRunId: plEv.runId,
                pausedNodeId: nextPausedNode,
                pausePhase:
                  nextPipelineStatus === 'waiting_review'
                    ? plEv.pausePhase ?? prev.state.pausePhase
                    : undefined,
                nodeStates: nextNodeStates,
              },
            };
          });

          if (
            plEv.type === 'run-completed' ||
            plEv.type === 'run-failed' ||
            plEv.type === 'run-cancelled' ||
            plEv.type === 'node-waiting-review'
          ) {
            void loadPipelineWorkspace(plEv.projectSlug, plEv.pipelineId);
          }
        }
      },
    );
  }, [authNeeded, loadPipelineWorkspace]);

  const handleSelectProject = async (slug: string, pipelineId?: string) => {
    const targetProj = projects.find((p) => p.slug === slug);
    const nextPid =
      pipelineId ||
      (slug === activeSlug && activePipelineId) ||
      targetProj?.defaultPipelineId ||
      targetProj?.pipelines[0]?.id ||
      'default';
    setActiveSlug(slug);
    setActivePipelineId(nextPid);
    await loadPipelineWorkspace(slug, nextPid);
  };

  const handleCreateProject = async (payload: {
    slug: string;
    title: string;
    theme: 'obsidian-studio' | 'ivory-editorial' | 'cyber-emerald';
    templateId: string;
  }) => {
    try {
      const res = await apiRequest<{ project: ProjectSummaryDto }>('/api/projects', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      await loadAll(res.project.slug, res.project.defaultPipelineId);
      setActiveTab('pipeline');
      notify(`✔ 已创建多流水线工程: ${res.project.slug}`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'error');
      throw err;
    }
  };

  const handleCreateDemo = async () => {
    setBusyDemo(true);
    try {
      const res = await apiRequest<{ project: ProjectSummaryDto }>('/api/projects', {
        method: 'POST',
        body: JSON.stringify({ demo: true, slug: 'demo-coodance-launch' }),
      });
      await loadAll(res.project.slug, res.project.defaultPipelineId);
      setActiveTab('pipeline');
      notify(
        '✔ 10 镜官方宣传示例已加载至经典四步流水线画布，可展开 5 轨工作台预览或直接渲染！',
        'success',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyDemo(false);
    }
  };

  const handleDeleteProject = async (slug: string) => {
    try {
      await apiRequest(`/api/projects/${encodeURIComponent(slug)}`, { method: 'DELETE' });
      await loadAll();
      notify(`已删除工程: ${slug}`, 'info');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleInstantiatePipeline = async (payload: {
    templateId?: string;
    blank?: boolean;
    dsl?: string;
    name: string;
  }) => {
    if (!activeSlug) return;
    try {
      const res = await apiRequest<{ pipeline: PipelineGraphDto; project: ProjectSummaryDto }>(
        `/api/projects/${encodeURIComponent(activeSlug)}/pipelines`,
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
      );
      await loadAll(activeSlug, res.pipeline.id);
      setActiveTab('pipeline');
      notify(`✔ 已新增流水线: ${res.pipeline.name}`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'error');
      throw err;
    }
  };

  const handleDuplicatePipeline = async (slug: string, pipelineId: string) => {
    try {
      const res = await apiRequest<{ pipeline: PipelineGraphDto }>(
        `/api/projects/${encodeURIComponent(slug)}/pipelines/${encodeURIComponent(pipelineId)}/duplicate`,
        { method: 'POST', body: JSON.stringify({}) },
      );
      await loadAll(slug, res.pipeline.id);
      notify(`✔ 已复制流水线: ${res.pipeline.name}`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleDeletePipeline = async (slug: string, pipelineId: string) => {
    try {
      await apiRequest(
        `/api/projects/${encodeURIComponent(slug)}/pipelines/${encodeURIComponent(pipelineId)}`,
        { method: 'DELETE' },
      );
      await loadAll(slug);
      notify(`已删除流水线: ${pipelineId}`, 'info');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleImportDslAsTemplate = async (dslJson: string, name?: string) => {
    try {
      await apiRequest('/api/templates/import-dsl', {
        method: 'POST',
        body: JSON.stringify({ dsl: dslJson, name }),
      });
      await loadTemplates();
      notify('✔ 已导入 DSL 到全局模板库', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'error');
      throw err;
    }
  };

  const handleDeleteCustomTemplate = async (templateId: string) => {
    try {
      await apiRequest(`/api/templates/${encodeURIComponent(templateId)}`, { method: 'DELETE' });
      await loadTemplates();
      notify('已删除自定义模板', 'info');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleSaveSettings = async (next: SettingsDto) => {
    try {
      const res = await apiRequest<{ settings: SettingsDto; ffmpeg: FfmpegHealthDto }>(
        '/api/settings',
        { method: 'PUT', body: JSON.stringify(next) },
      );
      setSettings(res.settings);
      setFfmpeg(res.ffmpeg);
      setWorkspaceDir(res.settings.workspaceDir);
      await loadAll();
      notify('✔ 设置已保存', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'error');
      throw err;
    }
  };

  const handleQuickSnapshot = async () => {
    if (!activeSlug) return;
    try {
      const res = await apiRequest<{ snapshot: { tag: string } }>(
        `/api/projects/${encodeURIComponent(activeSlug)}/snapshots`,
        { method: 'POST', body: JSON.stringify({ note: 'Quick studio snapshot' }) },
      );
      if (activePipelineId) {
        await loadPipelineWorkspace(activeSlug, activePipelineId);
      }
      notify(`✔ 已生成工程快照 ${res.snapshot.tag}`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleApproveReviewFromWorkbench = async (): Promise<boolean> => {
    if (!activeSlug || !activePipelineId || !workspace?.state) return false;
    const runId = workspace.state.activeRunId || workspace.state.lastRunId;
    if (!runId) return false;
    try {
      await apiRequest(
        `/api/projects/${encodeURIComponent(activeSlug)}/pipelines/${encodeURIComponent(activePipelineId)}/runs/${encodeURIComponent(runId)}/resume`,
        { method: 'POST' },
      );
      notify('✔ 人工审校已通过，流水线继续向下游执行', 'success');
      return true;
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'error');
      return false;
    }
  };

  const openUpdateCenter = () => {
    setShowUpdateModal(true);
    if (updateStatus.phase === 'idle') {
      void handleCheckUpdates(true);
    }
  };

  const isFramelessDesktop = Boolean(window.coodanceDesktop?.customTitleBar);
  const shellClasses = cn(
    'studio-shell flex flex-col w-full h-full bg-canvas overflow-hidden relative',
    isFramelessDesktop && 'desktop-frameless',
    windowState.isMaximized && 'is-maximized',
    windowState.isFullScreen && 'is-fullscreen',
  );

  if (authNeeded) {
    return (
      <div
        className={cn(
          'auth-shell flex flex-col w-full h-full bg-canvas relative',
          isFramelessDesktop && 'desktop-frameless',
          windowState.isMaximized && 'is-maximized',
        )}
      >
        {isFramelessDesktop ? (
          <header className="studio-topbar is-desktop has-window-controls">
            <div className="flex items-center gap-2">
              <BrandMark size="sm" />
              <span className="text-[13.5px] font-bold tracking-[-0.02em] text-text-primary">
                CooDance
              </span>
            </div>
            <div className="flex items-center h-full">
              <DesktopWindowControls
                lang={lang}
                windowState={windowState}
                onWindowStateChange={setWindowState}
              />
            </div>
          </header>
        ) : null}

        <div className="flex-1 flex items-center justify-center p-6">
          <div className="w-[380px] p-6 rounded-[10px] bg-panel border border-border-strong shadow-studio-lg flex flex-col gap-3.5">
            <div className="flex items-center gap-3">
              <BrandMark size="md" />
              <div>
                <h2 className="m-0 text-[14px] font-semibold text-text-primary">
                  CooDance Web 访问认证
                </h2>
                <div className="text-[11.5px] text-text-muted mt-0.5">自托管访问口令保护</div>
              </div>
            </div>
            <StudioInput
              type="password"
              mono
              placeholder="输入 COODANCE_ACCESS_TOKEN..."
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
            />
            <Button
              variant="primary"
              size="md"
              onClick={() => {
                setStoredToken(tokenInput.trim());
                void loadAll();
              }}
              className="w-full"
            >
              解锁工作台
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <StudioTooltipProvider>
      <div className={shellClasses}>
        {/* Top Precision Title Bar */}
        <StudioTitleBar
          lang={lang}
          uiTheme={uiTheme}
          activeTab={activeTab}
          activeSlug={activeSlug}
          windowState={windowState}
          updateStatus={updateStatus}
          onSelectTab={setActiveTab}
          onOpenTemplates={() => setShowTemplates(true)}
          onOpenCommandPalette={() => setShowCommandPalette(true)}
          onOpenAgentHub={() => setShowAgentHub(true)}
          onOpenUpdateModal={openUpdateCenter}
          onQuickSnapshot={() => void handleQuickSnapshot()}
          onToggleLang={() => setLang((l) => (l === 'zh-CN' ? 'en-US' : 'zh-CN'))}
          onToggleTheme={() => setUiTheme((th) => (th === 'dark' ? 'light' : 'dark'))}
          onOpenSettings={() => {
            setSettingsFocusSection('general');
            setShowSettings(true);
          }}
          onWindowStateChange={setWindowState}
        />

        {/* Main Resizable Shell: Left Multi-Pipeline Sidebar + Main Stage */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          <Group orientation="horizontal" className="flex-1 min-h-0">
            <Panel defaultSize="264px" minSize="210px" maxSize="380px">
              <ProjectSidebar
                lang={lang}
                workspaceDir={workspaceDir}
                projects={projects}
                templates={templates}
                activeSlug={activeSlug}
                activePipelineId={activePipelineId}
                busyDemo={busyDemo}
                onSelectProject={(slug, pid) => void handleSelectProject(slug, pid)}
                onCreateProject={handleCreateProject}
                onCreateDemo={handleCreateDemo}
                onDeleteProject={handleDeleteProject}
                onOpenNewPipelineModal={() => setShowTemplates(true)}
                onDuplicatePipeline={handleDuplicatePipeline}
                onDeletePipeline={handleDeletePipeline}
                onChangeWorkspaceDir={async (dir) => {
                  if (settings) {
                    await handleSaveSettings({ ...settings, workspaceDir: dir });
                  }
                }}
              />
            </Panel>

            <ResizeHandle />

            <Panel minSize="48%">
              <main className="h-full w-full flex flex-col min-w-0 min-h-0 overflow-hidden bg-canvas">
                {/* Live Job Progress Banner */}
                {liveProgress ? (
                  <div className="flex items-center gap-3 px-3.5 h-8 bg-panel border-b border-border-subtle shrink-0 text-[11.5px]">
                    <span className="w-1.5 h-1.5 rounded-full bg-accent shrink-0" />
                    <span className="font-mono text-[10.5px] font-semibold uppercase text-accent">
                      {liveProgress.pipelineId
                        ? `${liveProgress.pipelineId}:${liveProgress.nodeId || liveProgress.kind}`
                        : liveProgress.kind}
                    </span>
                    <div className="w-[150px] h-1 rounded-full bg-hover overflow-hidden shrink-0">
                      <div
                        className="h-full bg-accent transition-all duration-150"
                        style={{ width: `${Math.round(liveProgress.progress * 100)}%` }}
                      />
                    </div>
                    <span className="text-text-primary truncate">{liveProgress.message}</span>
                  </div>
                ) : null}

                {/* Project & Active Pipeline Context Strip */}
                {workspace ? (
                  <div className="flex items-center justify-between gap-3 px-3.5 h-8 bg-panel/75 border-b border-border-subtle text-[11.5px] shrink-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald shrink-0" />
                      <span className="font-semibold text-text-primary truncate">
                        {workspace.summary.title}
                      </span>
                      <span className="text-text-muted">/</span>
                      <span className="inline-flex items-center gap-1 font-mono text-[11px] text-accent truncate">
                        <Workflow size={11} />
                        <span>{workspace.graph?.name || workspace.pipelineId}</span>
                      </span>
                      {window.coodanceDesktop?.isDesktop ? (
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => void window.coodanceDesktop?.revealPath(workspace.summary.path)}
                          className="h-5 px-1.5 text-[10.5px]"
                        >
                          <FolderOpen size={11} />
                          <span>{lang === 'zh-CN' ? '目录' : 'Reveal'}</span>
                        </Button>
                      ) : null}
                    </div>

                    <div className="flex items-center gap-2 shrink-0 font-mono text-[10.5px] text-text-muted">
                      <Radio
                        size={11}
                        className={lastHotReload ? 'text-accent' : 'text-emerald'}
                      />
                      <span className="truncate max-w-[260px]">
                        {lastHotReload
                          ? `${lang === 'zh-CN' ? '热更新' : 'Sync'}: ${lastHotReload}`
                          : lang === 'zh-CN'
                            ? '多流水线磁盘监听中'
                            : 'Multi-pipeline watch active'}
                      </span>
                    </div>
                  </div>
                ) : null}

                {/* Active Stage View or Welcome State */}
                {!workspace || !workspace.graph || !workspace.state ? (
                  <div className="flex-1 flex flex-col items-center justify-center gap-4 p-10 text-center">
                    <BrandMark size="lg" />
                    <div className="flex flex-col gap-1.5 max-w-[520px]">
                      <h2 className="m-0 text-[20px] font-bold tracking-[-0.025em] text-text-primary">
                        {t(lang, 'emptyTitle')}
                      </h2>
                      <p className="m-0 text-[13px] leading-relaxed text-text-secondary">
                        {t(lang, 'emptyDesc')}
                      </p>
                    </div>
                    <Button
                      variant="primary"
                      size="md"
                      disabled={busyDemo}
                      onClick={() => void handleCreateDemo()}
                    >
                      <Play size={13} />
                      <span>
                        {busyDemo ? '正在初始化 10 镜宣传示例...' : t(lang, 'createDemo')}
                      </span>
                    </Button>
                  </div>
                ) : (
                  <>
                    {activeTab === 'pipeline' ? (
                      <PipelineCanvasView
                        lang={lang}
                        projectSlug={workspace.summary.slug}
                        pipelineId={workspace.pipelineId}
                        graph={workspace.graph}
                        state={workspace.state}
                        runs={workspace.runs || []}
                        validation={workspace.validation || null}
                        categories={categories}
                        modules={modules}
                        siblingPipelines={workspace.summary.pipelines || []}
                        liveEvents={pipelineEvents}
                        onGraphSaved={(nextGraph: PipelineGraphDto, nextValidation: GraphValidationResultDto) => {
                          setWorkspace((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  graph: nextGraph,
                                  validation: nextValidation,
                                  pipelineSummary: prev.pipelineSummary
                                    ? {
                                        ...prev.pipelineSummary,
                                        name: nextGraph.name,
                                        description: nextGraph.description,
                                        nodeCount: nextGraph.nodes.length,
                                        edgeCount: nextGraph.edges.length,
                                        updatedAt: nextGraph.updatedAt,
                                      }
                                    : prev.pipelineSummary,
                                }
                              : prev,
                          );
                          setProjects((prev) =>
                            prev.map((proj) => {
                              if (proj.slug !== workspace.summary.slug) return proj;
                              return {
                                ...proj,
                                pipelines: proj.pipelines.map((pl) =>
                                  pl.id === nextGraph.id
                                    ? {
                                        ...pl,
                                        name: nextGraph.name,
                                        description: nextGraph.description,
                                        nodeCount: nextGraph.nodes.length,
                                        edgeCount: nextGraph.edges.length,
                                        updatedAt: nextGraph.updatedAt,
                                      }
                                    : pl,
                                ),
                              };
                            }),
                          );
                        }}
                        onRefresh={async () => {
                          await loadPipelineWorkspace(workspace.summary.slug, workspace.pipelineId);
                        }}
                        onTemplatesChanged={loadTemplates}
                        onOpenWorkbench={(nodeId, kind, label) => {
                          setActiveWorkbench({ nodeId, kind, label });
                        }}
                        onNotify={notify}
                      />
                    ) : null}

                    {activeTab === 'assets' ? (
                      <AssetInspectorView
                        lang={lang}
                        workspace={workspace}
                        onRefresh={async () => {
                          await loadPipelineWorkspace(workspace.summary.slug, workspace.pipelineId);
                        }}
                        onNotify={notify}
                        onPickVideoTrim={(assetPath, trimStartSec) => {
                          setPendingTrimPick({ assetPath, trimStartSec });
                          const sbNode = workspace.graph?.nodes.find(
                            (n) => n.type === 'editor.storyboard-edit',
                          );
                          setActiveWorkbench({
                            nodeId: sbNode?.id || 'storyboard_edit',
                            kind: 'storyboard',
                            label:
                              sbNode?.label ||
                              (lang === 'zh-CN' ? '分镜校验与 5 轨精剪工作台' : 'Storyboard Studio'),
                          });
                        }}
                      />
                    ) : null}

                    {activeTab === 'render' ? (
                      <RenderSnapshotsView
                        lang={lang}
                        uiTheme={uiTheme}
                        workspace={workspace}
                        renderLogs={renderLogs}
                        onRefresh={async () => {
                          await loadPipelineWorkspace(workspace.summary.slug, workspace.pipelineId);
                        }}
                        onNotify={notify}
                      />
                    ) : null}
                  </>
                )}
              </main>
            </Panel>
          </Group>
        </div>

        {/* Fullscreen Expandable Visual Node Workbench Overlay */}
        {activeWorkbench && workspace && settings ? (
          <NodeWorkbenchModal
            open
            lang={lang}
            uiTheme={uiTheme}
            workbenchKind={activeWorkbench.kind}
            nodeLabel={activeWorkbench.label}
            isWaitingReview={
              workspace.state?.status === 'waiting_review' &&
              workspace.state?.pausedNodeId === activeWorkbench.nodeId
            }
            workspace={workspace}
            settings={settings}
            renderLogs={renderLogs}
            pendingTrimPick={pendingTrimPick}
            onConsumedTrimPick={() => setPendingTrimPick(null)}
            onPickVideoTrim={(assetPath, trimStartSec) => {
              setPendingTrimPick({ assetPath, trimStartSec });
              const sbNode = workspace.graph?.nodes.find(
                (n) => n.type === 'editor.storyboard-edit',
              );
              setActiveWorkbench({
                nodeId: sbNode?.id || 'storyboard_edit',
                kind: 'storyboard',
                label:
                  sbNode?.label ||
                  (lang === 'zh-CN' ? '分镜校验与 5 轨精剪工作台' : 'Storyboard Studio'),
              });
            }}
            onRefresh={async () => {
              await loadPipelineWorkspace(workspace.summary.slug, workspace.pipelineId);
            }}
            onNotify={notify}
            onClose={() => setActiveWorkbench(null)}
            onApproveAndResume={handleApproveReviewFromWorkbench}
          />
        ) : null}

        {/* Pipeline Template Gallery & DSL Import Modal */}
        <TemplateGalleryModal
          open={showTemplates}
          lang={lang}
          templates={templates}
          activeProjectSlug={activeSlug}
          onClose={() => setShowTemplates(false)}
          onInstantiateTemplate={handleInstantiatePipeline}
          onImportDslAsTemplate={handleImportDslAsTemplate}
          onDeleteCustomTemplate={handleDeleteCustomTemplate}
        />

        {/* Floating Toast */}
        {toast ? (
          <div
            role="status"
            className={cn(
              'fixed bottom-4 right-4 z-[120] max-w-[420px] px-3.5 py-2.5 rounded-[8px]',
              'bg-elevated border border-border-strong shadow-studio-lg text-[12px] text-text-primary border-l-2',
              toast.level === 'error'
                ? 'border-l-danger'
                : toast.level === 'success'
                  ? 'border-l-emerald'
                  : 'border-l-accent',
            )}
          >
            {toast.msg}
          </div>
        ) : null}

        {/* Command Palette */}
        <CommandPalette
          open={showCommandPalette}
          onOpenChange={setShowCommandPalette}
          lang={lang}
          uiTheme={uiTheme}
          projects={projects}
          activeSlug={activeSlug}
          onSelectTab={setActiveTab}
          onSelectProject={(slug) => void handleSelectProject(slug)}
          onQuickSnapshot={() => void handleQuickSnapshot()}
          onOpenTemplates={() => setShowTemplates(true)}
          onOpenSettings={() => {
            setSettingsFocusSection('general');
            setShowSettings(true);
          }}
          onOpenAgentHub={() => setShowAgentHub(true)}
          onOpenUpdateModal={openUpdateCenter}
          onToggleTheme={() => setUiTheme((th) => (th === 'dark' ? 'light' : 'dark'))}
          onToggleLang={() => setLang((l) => (l === 'zh-CN' ? 'en-US' : 'zh-CN'))}
        />

        {/* Settings Modal */}
        {showSettings && settings ? (
          <SettingsModal
            lang={lang}
            settings={settings}
            ffmpeg={ffmpeg}
            updateStatus={updateStatus}
            focusSection={settingsFocusSection}
            onClose={() => setShowSettings(false)}
            onSave={handleSaveSettings}
            onOpenUpdateCenter={openUpdateCenter}
            onTestMirrors={handleTestUpdateMirrors}
          />
        ) : null}

        {/* Software Update Modal */}
        {showUpdateModal ? (
          <UpdateModal
            lang={lang}
            isDesktop={isDesktop}
            status={updateStatus}
            updateSettings={settings?.update || FALLBACK_UPDATE_SETTINGS}
            onClose={() => setShowUpdateModal(false)}
            onCheckNow={() => handleCheckUpdates(true)}
            onStartDownload={handleStartUpdateDownload}
            onCancelDownload={handleCancelUpdateDownload}
            onInstallNow={handleInstallUpdate}
            onQuitForInstall={handleQuitForInstall}
            onSkipVersion={handleSkipUpdateVersion}
            onOpenSettings={() => {
              setShowUpdateModal(false);
              setSettingsFocusSection('update');
              setShowSettings(true);
            }}
            onRevealDownload={handleRevealUpdateDownload}
            onNotify={notify}
          />
        ) : null}

        {/* Agent Hub Modal */}
        {showAgentHub && settings ? (
          <AgentHubModal
            lang={lang}
            uiTheme={uiTheme}
            settings={settings}
            activeProjectSlug={activeSlug}
            activePipelineId={activePipelineId}
            onClose={() => setShowAgentHub(false)}
            onSaveSettings={handleSaveSettings}
            onNotify={notify}
          />
        ) : null}
      </div>
    </StudioTooltipProvider>
  );
};
