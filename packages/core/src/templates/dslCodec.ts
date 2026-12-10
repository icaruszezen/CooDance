import { z } from 'zod';
import { PipelineDslDocument, PipelineGraph } from '../types/index.js';
import { validatePipelineGraph } from '../engine/graphValidator.js';
import { ModuleRegistry, defaultModuleRegistry } from '../modules/registry.js';

const PipelineNodeSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  label: z.string().min(1),
  position: z.object({ x: z.number(), y: z.number() }),
  size: z.object({ width: z.number().positive(), height: z.number().positive() }).optional(),
  parentId: z.string().optional(),
  config: z.record(z.unknown()).default({}),
  inputs: z.record(z.string()).optional(),
  reviewBreakpoint: z
    .object({
      pauseBefore: z.boolean().optional(),
      pauseAfter: z.boolean().optional(),
      note: z.string().optional(),
    })
    .optional(),
  disabled: z.boolean().optional(),
});

const PipelineEdgeSchema = z.object({
  id: z.string().min(1),
  source: z.string().min(1),
  sourceHandle: z.string().optional(),
  target: z.string().min(1),
  targetHandle: z.string().optional(),
  label: z.string().optional(),
});

const PipelineDslSchema = z.object({
  schemaVersion: z.literal('coodance-pipeline/v2'),
  exportedAt: z.string().optional(),
  meta: z.object({
    name: z.string().min(1),
    nameEn: z.string().optional(),
    description: z.string().optional(),
    descriptionEn: z.string().optional(),
    tags: z.array(z.string()).optional(),
    icon: z.string().optional(),
    version: z.string().optional(),
  }),
  graph: z.object({
    name: z.string().min(1),
    description: z.string().optional(),
    version: z.string().default('2.0.0'),
    sourceTemplateId: z.string().optional(),
    viewport: z.object({ x: z.number(), y: z.number(), zoom: z.number() }).optional(),
    nodes: z.array(PipelineNodeSchema),
    edges: z.array(PipelineEdgeSchema),
  }),
});

export function exportPipelineToDsl(
  graph: PipelineGraph,
  metaOverride?: Partial<PipelineDslDocument['meta']>,
): PipelineDslDocument {
  const { id: _id, createdAt: _c, updatedAt: _u, ...restGraph } = graph;
  return {
    schemaVersion: 'coodance-pipeline/v2',
    exportedAt: new Date().toISOString(),
    meta: {
      name: metaOverride?.name || graph.name,
      nameEn: metaOverride?.nameEn,
      description: metaOverride?.description ?? graph.description ?? '',
      descriptionEn: metaOverride?.descriptionEn,
      tags: metaOverride?.tags || ['DSL'],
      icon: metaOverride?.icon || 'Workflow',
      version: metaOverride?.version || graph.version || '2.0.0',
    },
    graph: JSON.parse(JSON.stringify(restGraph)),
  };
}

export function parseAndValidatePipelineDsl(
  input: string | unknown,
  registry: ModuleRegistry = defaultModuleRegistry,
): PipelineDslDocument {
  const rawObj = typeof input === 'string' ? JSON.parse(input) : input;
  const parsed = PipelineDslSchema.safeParse(rawObj);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new Error(
      `Invalid Pipeline DSL at "${first?.path.join('.') || 'root'}": ${first?.message || 'Schema error'}`,
    );
  }

  const doc = parsed.data as unknown as PipelineDslDocument;
  const tempGraph: PipelineGraph = {
    id: 'dsl-preview',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...doc.graph,
  };
  const check = validatePipelineGraph(tempGraph, registry);
  if (!check.valid) {
    throw new Error(`Pipeline DSL graph validation failed: ${check.errors[0]?.message}`);
  }

  return {
    ...doc,
    exportedAt: doc.exportedAt || new Date().toISOString(),
  };
}
