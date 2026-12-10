import fs from 'node:fs';
import path from 'node:path';
import { PipelineGraph, PipelineTemplate } from '../types/index.js';
import { getUserTemplatesDir, sanitizeSlug } from '../infra/paths.js';
import { buildClassicCodeAsVideoTemplate } from './builtin/classicCodeAsVideo.js';
import { buildAiTopicToVideoTemplate } from './builtin/aiTopicToVideo.js';
import { parseAndValidatePipelineDsl } from './dslCodec.js';
import { validatePipelineGraph } from '../engine/graphValidator.js';
import { defaultModuleRegistry } from '../modules/registry.js';

export function getBuiltinTemplates(): PipelineTemplate[] {
  return [buildClassicCodeAsVideoTemplate(), buildAiTopicToVideoTemplate()];
}

export function buildBlankPipelineGraph(id: string, name: string, description = ''): PipelineGraph {
  const now = new Date().toISOString();
  return {
    id,
    name,
    description,
    version: '2.0.0',
    createdAt: now,
    updatedAt: now,
    viewport: { x: 40, y: 60, zoom: 0.9 },
    nodes: [
      {
        id: 'start',
        type: 'control.start',
        label: '开始 / 输入',
        position: { x: 80, y: 180 },
        config: {
          topic: name,
          theme: 'obsidian-studio',
          aspectRatio: '16:9',
          variables: [],
        },
      },
      {
        id: 'end',
        type: 'control.end',
        label: '结束 / 输出',
        position: { x: 560, y: 180 },
        config: {
          outputMappings: [],
        },
      },
    ],
    edges: [{ id: 'e-start-end', source: 'start', target: 'end' }],
  };
}

export function listUserTemplates(): PipelineTemplate[] {
  const dir = getUserTemplatesDir();
  if (!fs.existsSync(dir)) return [];

  const templates: PipelineTemplate[] = [];
  for (const entry of fs.readdirSync(dir)) {
    if (!entry.endsWith('.json')) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, entry), 'utf8')) as PipelineTemplate;
      if (parsed && parsed.id && parsed.graph && Array.isArray(parsed.graph.nodes)) {
        templates.push({ ...parsed, category: 'custom' });
      }
    } catch {
      // skip invalid template json
    }
  }
  return templates.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function listAllTemplates(): PipelineTemplate[] {
  return [...getBuiltinTemplates(), ...listUserTemplates()];
}

export function getTemplateById(templateId: string): PipelineTemplate | null {
  return listAllTemplates().find((t) => t.id === templateId) || null;
}

export function saveCustomTemplate(params: {
  id?: string;
  name: string;
  nameEn?: string;
  description?: string;
  descriptionEn?: string;
  tags?: string[];
  icon?: string;
  graph: PipelineGraph | Omit<PipelineGraph, 'id' | 'createdAt' | 'updatedAt'>;
}): PipelineTemplate {
  const dir = getUserTemplatesDir();
  const baseId = sanitizeSlug(params.id?.trim() || params.name || `template-${Date.now()}`);
  const isBuiltinCollision = getBuiltinTemplates().some((t) => t.id === baseId);
  const finalId = isBuiltinCollision ? `custom-${baseId}` : baseId;
  const now = new Date().toISOString();

  const rawGraph = params.graph as Partial<PipelineGraph>;
  if (!rawGraph || !Array.isArray(rawGraph.nodes) || !Array.isArray(rawGraph.edges)) {
    throw new Error('Template graph must contain valid `nodes` and `edges` arrays.');
  }
  const trimmedName = (params.name || '').trim();
  if (!trimmedName) {
    throw new Error('Template name is required.');
  }

  const cleanGraph: Omit<PipelineGraph, 'id' | 'createdAt' | 'updatedAt'> = {
    name: trimmedName,
    description: params.description?.trim() ?? rawGraph.description ?? '',
    version: rawGraph.version || '2.0.0',
    sourceTemplateId: finalId,
    viewport: rawGraph.viewport,
    nodes: JSON.parse(JSON.stringify(rawGraph.nodes)),
    edges: JSON.parse(JSON.stringify(rawGraph.edges)),
  };

  const validationTarget: PipelineGraph = {
    ...cleanGraph,
    id:
      typeof rawGraph.id === 'string' && rawGraph.id.trim()
        ? rawGraph.id.trim()
        : '__template_validation__',
    createdAt: now,
    updatedAt: now,
  };
  const check = validatePipelineGraph(validationTarget, defaultModuleRegistry);
  if (!check.valid) {
    throw new Error(
      `Template graph validation failed: ${check.errors[0]?.message || 'Invalid pipeline graph'}`,
    );
  }

  const template: PipelineTemplate = {
    id: finalId,
    name: trimmedName,
    nameEn: params.nameEn?.trim() || trimmedName,
    description: params.description?.trim() || '用户自定义流水线模板',
    descriptionEn: params.descriptionEn?.trim() || params.description?.trim() || 'Custom pipeline template',
    category: 'custom',
    tags: params.tags && params.tags.length > 0 ? params.tags : ['自定义模板'],
    icon: params.icon || 'Workflow',
    version: '2.0.0',
    createdAt: now,
    updatedAt: now,
    graph: cleanGraph,
  };

  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, `${finalId}.json`);
  fs.writeFileSync(filePath, JSON.stringify(template, null, 2), 'utf8');
  return template;
}

export function importTemplateFromDsl(
  dslInput: string | unknown,
  overrideName?: string,
): PipelineTemplate {
  const doc = parseAndValidatePipelineDsl(dslInput);
  return saveCustomTemplate({
    name: overrideName?.trim() || doc.meta.name || doc.graph.name,
    nameEn: doc.meta.nameEn,
    description: doc.meta.description || doc.graph.description,
    descriptionEn: doc.meta.descriptionEn,
    tags: doc.meta.tags,
    icon: doc.meta.icon,
    graph: doc.graph,
  });
}

export function deleteCustomTemplate(templateId: string): boolean {
  if (getBuiltinTemplates().some((t) => t.id === templateId)) {
    throw new Error(`Built-in template "${templateId}" cannot be deleted.`);
  }
  const safeId = sanitizeSlug(templateId);
  const filePath = path.join(getUserTemplatesDir(), `${safeId}.json`);
  if (!fs.existsSync(filePath)) return false;
  fs.unlinkSync(filePath);
  return true;
}

export function instantiateGraphFromTemplate(
  template: PipelineTemplate,
  pipelineId: string,
  overrides?: { name?: string; description?: string; theme?: string; topic?: string },
): PipelineGraph {
  const now = new Date().toISOString();
  const cloned = JSON.parse(JSON.stringify(template.graph)) as Omit<
    PipelineGraph,
    'id' | 'createdAt' | 'updatedAt'
  >;

  for (const node of cloned.nodes) {
    if (!node.config || typeof node.config !== 'object' || Array.isArray(node.config)) {
      node.config = {};
    }
    if (overrides?.theme || overrides?.topic) {
      if (node.type === 'control.start') {
        if (overrides.topic) node.config.topic = overrides.topic;
        if (overrides.theme) node.config.theme = overrides.theme;
      } else if (node.type === 'editor.storyboard-plan' && overrides.theme) {
        node.config.theme = overrides.theme;
      }
    }
  }

  return {
    ...cloned,
    id: pipelineId,
    name: overrides?.name?.trim() || cloned.name || template.name,
    description: overrides?.description ?? cloned.description ?? template.description,
    sourceTemplateId: template.id,
    createdAt: now,
    updatedAt: now,
  };
}
