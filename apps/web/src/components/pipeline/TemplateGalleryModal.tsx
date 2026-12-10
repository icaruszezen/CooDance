import React, { useState } from 'react';
import {
  FileCode2,
  Layers,
  Plus,
  Sparkles,
  Trash2,
  Upload,
  Workflow,
} from 'lucide-react';
import type { PipelineTemplateDto } from '../../api';
import type { UiLang } from '../../i18n';
import { Button, FieldLabel, SegmentedTabs, StudioDialog, StudioInput, cn } from '../ui';
import { renderModuleIcon } from './nodeIcons';

interface TemplateGalleryModalProps {
  open: boolean;
  lang: UiLang;
  templates: PipelineTemplateDto[];
  activeProjectSlug: string | null;
  onClose: () => void;
  onInstantiateTemplate: (payload: {
    templateId?: string;
    blank?: boolean;
    dsl?: string;
    name: string;
  }) => Promise<void>;
  onImportDslAsTemplate: (dslJson: string, name?: string) => Promise<void>;
  onDeleteCustomTemplate: (templateId: string) => Promise<void>;
}

export const TemplateGalleryModal: React.FC<TemplateGalleryModalProps> = ({
  open,
  lang,
  templates,
  activeProjectSlug,
  onClose,
  onInstantiateTemplate,
  onImportDslAsTemplate,
  onDeleteCustomTemplate,
}) => {
  const isZh = lang === 'zh-CN';
  const [tab, setTab] = useState<'gallery' | 'dsl'>('gallery');
  const [pipelineName, setPipelineName] = useState('');
  const [dslText, setDslText] = useState('');
  const [dslName, setDslName] = useState('');
  const [busy, setBusy] = useState(false);

  const official = templates.filter((t) => t.category === 'official');
  const custom = templates.filter((t) => t.category === 'custom');

  const handleUseTemplate = async (tpl: PipelineTemplateDto) => {
    if (!activeProjectSlug) return;
    setBusy(true);
    try {
      await onInstantiateTemplate({
        templateId: tpl.id,
        name: pipelineName.trim() || (isZh ? tpl.name : tpl.nameEn),
      });
      setPipelineName('');
      onClose();
    } catch {
      // Error toast is emitted by caller; keep dialog open so user can retry
    } finally {
      setBusy(false);
    }
  };

  const handleCreateBlank = async () => {
    if (!activeProjectSlug) return;
    setBusy(true);
    try {
      await onInstantiateTemplate({
        blank: true,
        name: pipelineName.trim() || (isZh ? '自定义空白流水线' : 'Blank Pipeline'),
      });
      setPipelineName('');
      onClose();
    } catch {
      // Error toast is emitted by caller
    } finally {
      setBusy(false);
    }
  };

  const handleImportDsl = async (mode: 'pipeline' | 'template') => {
    if (!dslText.trim()) return;
    setBusy(true);
    try {
      if (mode === 'template') {
        await onImportDslAsTemplate(dslText.trim(), dslName.trim() || undefined);
        setDslText('');
        setDslName('');
        setTab('gallery');
      } else if (activeProjectSlug) {
        await onInstantiateTemplate({
          dsl: dslText.trim(),
          name: dslName.trim() || (isZh ? '导入的 DSL 流水线' : 'Imported DSL Pipeline'),
        });
        setDslText('');
        setDslName('');
        onClose();
      }
    } catch {
      // Error toast is emitted by caller; keep DSL text so user can fix syntax
    } finally {
      setBusy(false);
    }
  };

  const renderCard = (tpl: PipelineTemplateDto) => (
    <div
      key={tpl.id}
      className="p-3.5 rounded-[10px] bg-canvas border border-border-strong hover:border-accent/60 transition-colors flex flex-col gap-2.5"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            className={cn(
              'w-8 h-8 rounded-[8px] flex items-center justify-center shrink-0 text-white',
              tpl.category === 'official' ? 'bg-accent' : 'bg-purple-600',
            )}
          >
            {renderModuleIcon(tpl.icon, 16)}
          </span>
          <div className="min-w-0">
            <div className="text-[13px] font-semibold text-text-primary truncate">
              {isZh ? tpl.name : tpl.nameEn}
            </div>
            <div className="text-[10.5px] font-mono text-text-muted">
              {tpl.graph.nodes.length} {isZh ? '个节点' : 'nodes'} · {tpl.graph.edges.length}{' '}
              {isZh ? '条连线' : 'edges'}
            </div>
          </div>
        </div>
        {tpl.category === 'custom' ? (
          <button
            type="button"
            onClick={() => void onDeleteCustomTemplate(tpl.id)}
            className="p-1 rounded text-text-muted hover:text-danger hover:bg-danger/10 cursor-pointer"
            title={isZh ? '删除自定义模板' : 'Delete custom template'}
          >
            <Trash2 size={13} />
          </button>
        ) : (
          <span className="px-1.5 py-0.5 rounded bg-accent/15 text-accent text-[9.5px] font-semibold shrink-0">
            {isZh ? '官方模板' : 'Official'}
          </span>
        )}
      </div>

      <p className="m-0 text-[11.5px] text-text-secondary leading-relaxed flex-1">
        {isZh ? tpl.description : tpl.descriptionEn}
      </p>

      <div className="flex items-center justify-between gap-2 pt-1">
        <div className="flex flex-wrap gap-1">
          {tpl.tags.slice(0, 4).map((tag) => (
            <span
              key={tag}
              className="px-1.5 py-0.5 rounded bg-panel border border-border-subtle text-[10px] text-text-muted"
            >
              {tag}
            </span>
          ))}
        </div>
        <Button
          size="xs"
          variant="primary"
          disabled={!activeProjectSlug || busy}
          onClick={() => void handleUseTemplate(tpl)}
        >
          <Plus size={11} />
          <span>{isZh ? '调用新建流水线' : 'Use Template'}</span>
        </Button>
      </div>
    </div>
  );

  return (
    <StudioDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={isZh ? '流水线模板库 & DSL 编排导入' : 'Pipeline Template Gallery & DSL Import'}
      description={
        isZh
          ? '直接调用内置经典四步流程、AI 主题一键成片模板，或管理保存的全局自定义模板。'
          : 'Instantiate built-in or saved custom pipeline templates, or import Dify-style JSON DSL.'
      }
      size="lg"
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <SegmentedTabs
            value={tab}
            onValueChange={(v) => setTab(v as 'gallery' | 'dsl')}
            items={[
              { value: 'gallery', label: isZh ? '模板画廊' : 'Template Gallery' },
              { value: 'dsl', label: isZh ? '导入 DSL JSON' : 'Import DSL JSON' },
            ]}
          />
          {tab === 'gallery' ? (
            <div className="flex items-center gap-2 flex-1 justify-end min-w-[240px]">
              <StudioInput
                placeholder={isZh ? '新流水线名称（可选）...' : 'New pipeline name (optional)...'}
                value={pipelineName}
                onChange={(e) => setPipelineName(e.target.value)}
                className="max-w-[220px]"
              />
              <Button
                size="sm"
                variant="default"
                disabled={!activeProjectSlug || busy}
                onClick={() => void handleCreateBlank()}
              >
                <Workflow size={13} />
                <span>{isZh ? '新建空白画布' : 'Blank Canvas'}</span>
              </Button>
            </div>
          ) : null}
        </div>

        {tab === 'gallery' ? (
          <div className="flex flex-col gap-4 max-h-[58vh] overflow-y-auto pr-1">
            <div>
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-text-secondary uppercase tracking-wider mb-2">
                <Sparkles size={12} className="text-accent" />
                <span>{isZh ? '官方内置模板' : 'Official Templates'}</span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {official.map(renderCard)}
              </div>
            </div>

            <div>
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-text-secondary uppercase tracking-wider mb-2">
                <Layers size={12} className="text-purple-400" />
                <span>
                  {isZh
                    ? `用户全局模板库 (${custom.length})`
                    : `Custom Global Templates (${custom.length})`}
                </span>
              </div>
              {custom.length === 0 ? (
                <div className="p-4 rounded-[8px] border border-dashed border-border-strong text-center text-[11.5px] text-text-muted">
                  {isZh
                    ? '暂无自定义模板。在画布顶部点击「另存为模板」即可将任意流水线保存到 ~/.coodance/templates/ 供所有工程复用。'
                    : 'No custom templates yet. Save any pipeline as a template from the canvas toolbar.'}
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {custom.map(renderCard)}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <FieldLabel>{isZh ? '名称覆盖（可选）' : 'Override Name (optional)'}</FieldLabel>
              <StudioInput
                value={dslName}
                onChange={(e) => setDslName(e.target.value)}
                placeholder={isZh ? '例如：竖屏混剪模板' : 'e.g. Vertical Shorts Pipeline'}
              />
            </div>
            <div className="flex flex-col gap-1">
              <FieldLabel>
                {isZh
                  ? '粘贴 CooDance Pipeline DSL JSON (schemaVersion: "coodance-pipeline/v2")'
                  : 'Paste CooDance Pipeline DSL JSON'}
              </FieldLabel>
              <textarea
                rows={12}
                value={dslText}
                onChange={(e) => setDslText(e.target.value)}
                placeholder='{"schemaVersion":"coodance-pipeline/v2","meta":{"name":"..."},"graph":{"nodes":[],"edges":[]}}'
                className="w-full rounded-[8px] bg-canvas border border-border-strong p-3 font-mono text-[11.5px] text-text-primary focus:outline-none focus:border-accent"
              />
            </div>
            <div className="flex items-center justify-end gap-2">
              <Button
                size="sm"
                variant="default"
                disabled={!dslText.trim() || busy}
                onClick={() => void handleImportDsl('template')}
              >
                <FileCode2 size={13} />
                <span>{isZh ? '保存进全局模板库' : 'Save to Templates'}</span>
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={!dslText.trim() || !activeProjectSlug || busy}
                onClick={() => void handleImportDsl('pipeline')}
              >
                <Upload size={13} />
                <span>{isZh ? '导入为当前工程新流水线' : 'Import as Pipeline'}</span>
              </Button>
            </div>
          </div>
        )}
      </div>
    </StudioDialog>
  );
};
