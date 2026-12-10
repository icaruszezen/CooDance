import React from 'react';
import { ArrowLeft, CheckCircle2, PauseCircle } from 'lucide-react';
import type {
  ProgressEventDto,
  ProjectWorkspaceDto,
  SettingsDto,
  WorkbenchKindDto,
} from '../../api';
import type { UiLang } from '../../i18n';
import { Button } from '../ui';
import { ScriptTtsView } from '../ScriptTtsView';
import { AssetInspectorView } from '../AssetInspectorView';
import { StoryboardStudioView } from '../StoryboardStudioView';
import { RenderSnapshotsView } from '../RenderSnapshotsView';

interface NodeWorkbenchModalProps {
  open: boolean;
  lang: UiLang;
  uiTheme: 'dark' | 'light';
  workbenchKind: WorkbenchKindDto;
  nodeLabel: string;
  isWaitingReview: boolean;
  workspace: ProjectWorkspaceDto;
  settings: SettingsDto;
  renderLogs: ProgressEventDto[];
  pendingTrimPick: { assetPath: string; trimStartSec: number } | null;
  onConsumedTrimPick: () => void;
  onPickVideoTrim: (assetPath: string, trimStartSec: number) => void;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, level?: 'info' | 'success' | 'error') => void;
  onClose: () => void;
  onApproveAndResume?: () => Promise<boolean>;
}

export const NodeWorkbenchModal: React.FC<NodeWorkbenchModalProps> = ({
  open,
  lang,
  uiTheme,
  workbenchKind,
  nodeLabel,
  isWaitingReview,
  workspace,
  settings,
  renderLogs,
  pendingTrimPick,
  onConsumedTrimPick,
  onPickVideoTrim,
  onRefresh,
  onNotify,
  onClose,
  onApproveAndResume,
}) => {
  if (!open) return null;
  const isZh = lang === 'zh-CN';

  return (
    <div className="fixed inset-0 z-[90] bg-canvas flex flex-col overflow-hidden">
      {/* Precision Top Bar */}
      <header className="h-11 px-4 bg-panel border-b border-border-strong flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <Button size="xs" variant="default" onClick={onClose}>
            <ArrowLeft size={12} />
            <span>{isZh ? '返回流水线画布' : 'Back to Pipeline Canvas'}</span>
          </Button>
          <div className="h-4 w-px bg-border-subtle" />
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[12.5px] font-semibold text-text-primary truncate">
              {nodeLabel}
            </span>
            <span className="font-mono text-[10.5px] text-text-muted px-1.5 py-0.5 rounded bg-canvas border border-border-subtle">
              {workspace.summary.slug} / {workspace.pipelineId}
            </span>
          </div>
          {isWaitingReview ? (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-300 text-[11px] font-medium">
              <PauseCircle size={12} />
              <span>{isZh ? '人工审校断点暂停中' : 'Paused for Review'}</span>
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {isWaitingReview && onApproveAndResume ? (
            <Button
              size="sm"
              variant="primary"
              onClick={async () => {
                const ok = await onApproveAndResume();
                if (ok) onClose();
              }}
            >
              <CheckCircle2 size={13} />
              <span>{isZh ? '确认定稿并继续下游流水线' : 'Approve & Resume Downstream'}</span>
            </Button>
          ) : null}
        </div>
      </header>

      {/* Embedded Full-Featured Interactive Workbench */}
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {workbenchKind === 'script' || workbenchKind === 'voice' ? (
          <ScriptTtsView
            lang={lang}
            uiTheme={uiTheme}
            workspace={workspace}
            settings={settings}
            onRefresh={onRefresh}
            onNotify={onNotify}
          />
        ) : null}

        {workbenchKind === 'assets' ? (
          <AssetInspectorView
            lang={lang}
            workspace={workspace}
            onRefresh={onRefresh}
            onNotify={onNotify}
            onPickVideoTrim={onPickVideoTrim}
          />
        ) : null}

        {workbenchKind === 'storyboard' ? (
          <StoryboardStudioView
            lang={lang}
            uiTheme={uiTheme}
            workspace={workspace}
            onRefresh={onRefresh}
            onNotify={onNotify}
            pendingTrimPick={pendingTrimPick}
            onConsumedTrimPick={onConsumedTrimPick}
          />
        ) : null}

        {workbenchKind === 'render' ? (
          <RenderSnapshotsView
            lang={lang}
            uiTheme={uiTheme}
            workspace={workspace}
            renderLogs={renderLogs}
            onRefresh={onRefresh}
            onNotify={onNotify}
          />
        ) : null}
      </div>
    </div>
  );
};
