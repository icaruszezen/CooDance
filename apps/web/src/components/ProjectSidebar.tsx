import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Film,
  FolderOpen,
  Loader2,
  PauseCircle,
  Play,
  Plus,
  Trash2,
  Workflow,
} from 'lucide-react';
import { PipelineTemplateDto, ProjectSummaryDto } from '../api';
import { UiLang, t } from '../i18n';
import {
  Button,
  FieldLabel,
  StudioDialog,
  StudioInput,
  StudioSelect,
  cn,
} from './ui';

interface ProjectSidebarProps {
  lang: UiLang;
  workspaceDir: string;
  projects: ProjectSummaryDto[];
  templates: PipelineTemplateDto[];
  activeSlug: string | null;
  activePipelineId: string | null;
  busyDemo: boolean;
  onSelectProject: (slug: string, pipelineId?: string) => void;
  onCreateProject: (payload: {
    slug: string;
    title: string;
    theme: 'obsidian-studio' | 'ivory-editorial' | 'cyber-emerald';
    templateId: string;
  }) => Promise<void>;
  onCreateDemo: () => Promise<void>;
  onDeleteProject: (slug: string) => Promise<void>;
  onOpenNewPipelineModal: (slug: string) => void;
  onDuplicatePipeline: (slug: string, pipelineId: string) => Promise<void>;
  onDeletePipeline: (slug: string, pipelineId: string) => Promise<void>;
  onChangeWorkspaceDir: (dir: string) => Promise<void>;
}

export const ProjectSidebar: React.FC<ProjectSidebarProps> = ({
  lang,
  workspaceDir,
  projects,
  templates,
  activeSlug,
  activePipelineId,
  busyDemo,
  onSelectProject,
  onCreateProject,
  onCreateDemo,
  onDeleteProject,
  onOpenNewPipelineModal,
  onDuplicatePipeline,
  onDeletePipeline,
  onChangeWorkspaceDir,
}) => {
  const [showNewModal, setShowNewModal] = useState(false);
  const [slug, setSlug] = useState('');
  const [title, setTitle] = useState('');
  const [theme, setTheme] = useState<'obsidian-studio' | 'ivory-editorial' | 'cyber-emerald'>(
    'obsidian-studio',
  );
  const [templateId, setTemplateId] = useState('classic-code-as-video');
  const [creating, setCreating] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const isZh = lang === 'zh-CN';

  const handlePickFolder = async () => {
    if (window.coodanceDesktop?.isDesktop) {
      const chosen = await window.coodanceDesktop.selectDirectory();
      if (chosen) {
        await onChangeWorkspaceDir(chosen);
      }
    }
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!slug.trim() && !title.trim()) return;
    setCreating(true);
    try {
      const targetSlug =
        slug.trim() ||
        title
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-');
      await onCreateProject({
        slug: targetSlug,
        title: title.trim() || targetSlug,
        theme,
        templateId,
      });
      setSlug('');
      setTitle('');
      setShowNewModal(false);
    } catch {
      // Error toast is emitted by caller; keep dialog open so user can adjust slug/title
    } finally {
      setCreating(false);
    }
  };

  const templateOptions = [
    ...templates.map((tpl) => ({
      value: tpl.id,
      label: isZh ? tpl.name : tpl.nameEn,
      hint: tpl.category === 'official' ? (isZh ? '官方' : 'Official') : isZh ? '自定义' : 'Custom',
    })),
    { value: 'blank', label: isZh ? '空白流水线画布' : 'Blank Pipeline Canvas', hint: 'Blank' },
  ];

  return (
    <aside className="flex flex-col h-full w-full bg-panel overflow-hidden select-none">
      {/* Workspace Directory Strip */}
      <div className="px-3 py-2.5 border-b border-border-subtle shrink-0">
        <div className="flex items-center justify-between gap-2 mb-1.5">
          <span className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-text-muted">
            {t(lang, 'workspace')}
          </span>
          {window.coodanceDesktop?.isDesktop ? (
            <Button size="xs" variant="ghost" onClick={handlePickFolder}>
              <FolderOpen size={11} />
              {t(lang, 'selectFolder')}
            </Button>
          ) : null}
        </div>

        <div
          title={workspaceDir}
          className="flex items-center gap-1.5 px-2 py-1 rounded-[5px] bg-canvas border border-border-subtle font-mono text-[11px] text-text-secondary"
        >
          <FolderOpen size={12} className="text-text-muted shrink-0" />
          <span className="truncate flex-1" style={{ direction: 'rtl', textAlign: 'left' }}>
            {workspaceDir || '~/CooDanceProjects'}
          </span>
        </div>
      </div>

      {/* Projects Section Header */}
      <div className="flex items-center justify-between px-3 py-2 border-b border-border-subtle shrink-0">
        <span className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-text-muted">
          {t(lang, 'projects')} <span className="font-mono">({projects.length})</span>
        </span>
        <Button
          id="btn-new-project"
          size="xs"
          variant="primary"
          onClick={() => setShowNewModal(true)}
        >
          <Plus size={12} />
          {t(lang, 'newProject')}
        </Button>
      </div>

      {/* Multi-Pipeline Project Tree */}
      <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-border-subtle">
        {projects.length === 0 ? (
          <div className="px-4 py-10 text-center text-text-muted text-[12px] leading-relaxed flex flex-col items-center gap-2">
            <Film size={20} className="opacity-45" />
            <div>
              {isZh
                ? '暂无视频工程，可新建多流水线工程或点击下方体验完整示例。'
                : 'No projects yet. Create one or seed the interactive demo below.'}
            </div>
          </div>
        ) : (
          projects.map((proj) => {
            const isProjActive = proj.slug === activeSlug;
            const isExpanded = !collapsed[proj.slug];
            const pipelines = proj.pipelines || [];

            return (
              <div key={proj.slug} className="flex flex-col">
                {/* Project Row */}
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => onSelectProject(proj.slug, proj.defaultPipelineId)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectProject(proj.slug, proj.defaultPipelineId);
                    }
                  }}
                  className={cn(
                    'group relative w-full text-left px-2.5 py-2 cursor-pointer transition-colors duration-100 outline-none flex flex-col gap-1',
                    isProjActive
                      ? 'bg-elevated/80 text-text-primary'
                      : 'bg-transparent text-text-secondary hover:bg-hover/60',
                  )}
                >
                  {isProjActive ? (
                    <span
                      aria-hidden="true"
                      className="absolute left-0 top-0 bottom-0 w-[2px] bg-accent"
                    />
                  ) : null}

                  <div className="flex items-center justify-between gap-1">
                    <div className="flex items-center gap-1 min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setCollapsed((prev) => ({ ...prev, [proj.slug]: !prev[proj.slug] }));
                        }}
                        className="p-0.5 rounded hover:bg-hover text-text-muted cursor-pointer shrink-0"
                      >
                        {isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                      </button>
                      <span
                        className={cn(
                          'text-[12.5px] truncate',
                          isProjActive ? 'font-semibold text-text-primary' : 'font-medium text-text-primary/90',
                        )}
                        title={proj.title}
                      >
                        {proj.title}
                      </span>
                    </div>

                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        title={isZh ? '为该工程添加新流水线' : 'Add pipeline to project'}
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectProject(proj.slug);
                          onOpenNewPipelineModal(proj.slug);
                        }}
                        className="opacity-0 group-hover:opacity-100 inline-flex h-5 w-5 items-center justify-center rounded-[4px] text-text-muted hover:text-accent hover:bg-accent/15 transition-all cursor-pointer"
                      >
                        <Plus size={11} />
                      </button>
                      <button
                        type="button"
                        title={isZh ? '删除工程' : 'Delete Project'}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (
                            window.confirm(
                              isZh
                                ? `确定删除工程 "${proj.slug}" 及其全部流水线吗？`
                                : `Delete project "${proj.slug}" and all its pipelines?`,
                            )
                          ) {
                            void onDeleteProject(proj.slug);
                          }
                        }}
                        className="opacity-0 group-hover:opacity-100 inline-flex h-5 w-5 items-center justify-center rounded-[4px] text-text-muted hover:text-danger hover:bg-danger-soft transition-all cursor-pointer"
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>
                  </div>

                  <div className="pl-5 flex items-center justify-between gap-2 font-mono text-[10px] text-text-muted">
                    <span className="truncate">{proj.slug}</span>
                    <span className="shrink-0">
                      {pipelines.length} {isZh ? '条流水线' : 'flows'} · {proj.assetCount}{' '}
                      {isZh ? '素材' : 'assets'}
                    </span>
                  </div>
                </div>

                {/* Nested Pipelines List */}
                {isExpanded ? (
                  <div className="bg-canvas/45 pl-4 pr-2 py-1.5 flex flex-col gap-1 border-t border-border-subtle/60">
                    {pipelines.map((pl) => {
                      const isPlActive = isProjActive && activePipelineId === pl.id;
                      const isPlRunning = pl.status === 'running' || pl.status === 'queued';
                      const isPlWaiting = pl.status === 'waiting_review';
                      return (
                        <div
                          key={pl.id}
                          role="button"
                          tabIndex={0}
                          onClick={() => onSelectProject(proj.slug, pl.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              onSelectProject(proj.slug, pl.id);
                            }
                          }}
                          className={cn(
                            'group/pl px-2 py-1.5 rounded-[6px] cursor-pointer flex items-center justify-between gap-1.5 transition-colors',
                            isPlActive
                              ? 'bg-accent/15 text-text-primary border border-accent/35'
                              : 'text-text-secondary hover:bg-hover/70 border border-transparent',
                          )}
                        >
                          <div className="flex items-center gap-1.5 min-w-0 flex-1">
                            {isPlRunning ? (
                              <Loader2 size={11} className="text-accent animate-spin shrink-0" />
                            ) : isPlWaiting ? (
                              <PauseCircle size={11} className="text-amber-400 shrink-0" />
                            ) : (
                              <Workflow
                                size={11}
                                className={cn(
                                  'shrink-0',
                                  pl.status === 'succeeded'
                                    ? 'text-emerald'
                                    : pl.status === 'failed'
                                      ? 'text-danger'
                                      : isPlActive
                                        ? 'text-accent'
                                        : 'text-text-muted',
                                )}
                              />
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="text-[11.5px] font-medium truncate leading-tight">
                                {pl.name}
                              </div>
                              <div className="text-[9.5px] font-mono text-text-muted truncate">
                                {pl.nodeCount}N
                                {pl.durationSec > 0 ? ` · ${pl.durationSec.toFixed(1)}s` : ''}
                                {pl.hasRenderedVideo ? ' · MP4' : ''}
                              </div>
                            </div>
                          </div>

                          <div className="opacity-0 group-hover/pl:opacity-100 flex items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              title={isZh ? '复制流水线' : 'Duplicate Pipeline'}
                              onClick={(e) => {
                                e.stopPropagation();
                                void onDuplicatePipeline(proj.slug, pl.id);
                              }}
                              className="p-0.5 rounded hover:bg-hover text-text-muted hover:text-text-primary cursor-pointer"
                            >
                              <Copy size={10} />
                            </button>
                            {pipelines.length > 1 ? (
                              <button
                                type="button"
                                title={isZh ? '删除流水线' : 'Delete Pipeline'}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (
                                    window.confirm(
                                      isZh
                                        ? `确定删除流水线 "${pl.name}" 吗？`
                                        : `Delete pipeline "${pl.name}"?`,
                                    )
                                  ) {
                                    void onDeletePipeline(proj.slug, pl.id);
                                  }
                                }}
                                className="p-0.5 rounded hover:bg-danger/15 text-text-muted hover:text-danger cursor-pointer"
                              >
                                <Trash2 size={10} />
                              </button>
                            ) : null}
                          </div>
                        </div>
                      );
                    })}

                    <button
                      type="button"
                      onClick={() => {
                        onSelectProject(proj.slug);
                        onOpenNewPipelineModal(proj.slug);
                      }}
                      className="mt-0.5 px-2 py-1 rounded-[5px] text-[11px] text-text-muted hover:text-accent hover:bg-hover/60 flex items-center gap-1.5 cursor-pointer transition-colors"
                    >
                      <Plus size={11} />
                      <span>{isZh ? '新增流水线（从模板 / 空白）' : 'Add Pipeline (Template / Blank)'}</span>
                    </button>
                  </div>
                ) : null}
              </div>
            );
          })
        )}
      </div>

      {/* Footer Demo Seeder */}
      <div className="p-2.5 border-t border-border-subtle shrink-0">
        <Button
          id="btn-seed-demo"
          size="sm"
          variant="default"
          disabled={busyDemo}
          onClick={() => void onCreateDemo()}
          className="w-full"
        >
          <Play size={12} className="text-accent" />
          {busyDemo
            ? isZh
              ? '正在生成 10 镜宣传示例...'
              : 'Generating 10-scene promo demo...'
            : t(lang, 'createDemo')}
        </Button>
      </div>

      {/* New Multi-Pipeline Project Dialog */}
      <StudioDialog
        open={showNewModal}
        onOpenChange={setShowNewModal}
        size="sm"
        title={isZh ? '新建多流水线视频工程' : 'New Multi-Pipeline Video Project'}
        description={
          isZh
            ? '初始化共享素材库、共享 TTS 缓存与 Git 仓库，并基于所选模板创建首条流水线（后续可随时追加多条并行流水线）。'
            : 'Initializes shared assets, TTS cache, Git repo, and the first pipeline from your chosen template.'
        }
        onSubmit={handleCreateSubmit}
        footer={
          <>
            <Button variant="ghost" onClick={() => setShowNewModal(false)}>
              {isZh ? '取消' : 'Cancel'}
            </Button>
            <Button type="submit" variant="primary" disabled={creating}>
              {creating
                ? isZh
                  ? '初始化中...'
                  : 'Initializing...'
                : isZh
                  ? '创建工程'
                  : 'Create Project'}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3.5">
          <div>
            <FieldLabel>{isZh ? '工程 / 视频标题' : 'Project / Video Title'}</FieldLabel>
            <StudioInput
              placeholder={
                isZh
                  ? '例如：产品发布会多版本视频工程'
                  : 'e.g. Product Launch Video Project'
              }
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
            />
          </div>

          <div>
            <FieldLabel hint="folder-name">
              {isZh ? '目录标识 (Slug)' : 'Folder Slug'}
            </FieldLabel>
            <StudioInput
              mono
              placeholder="product-launch-v2"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
            />
          </div>

          <div>
            <FieldLabel>{isZh ? '初始流水线模板' : 'Initial Pipeline Template'}</FieldLabel>
            <StudioSelect
              value={templateId}
              onValueChange={setTemplateId}
              options={templateOptions}
            />
          </div>

          <div>
            <FieldLabel>{isZh ? '默认视觉主题' : 'Default Visual Theme'}</FieldLabel>
            <StudioSelect
              value={theme}
              onValueChange={(v) => setTheme(v as typeof theme)}
              options={[
                { value: 'obsidian-studio', label: '暗影工坊', hint: 'Obsidian' },
                { value: 'ivory-editorial', label: '极简白昼', hint: 'Ivory' },
                { value: 'cyber-emerald', label: '赛博翠光', hint: 'Cyber Emerald' },
              ]}
            />
          </div>
        </div>
      </StudioDialog>
    </aside>
  );
};
