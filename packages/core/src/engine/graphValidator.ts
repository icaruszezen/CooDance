import {
  GraphValidationIssue,
  GraphValidationResult,
  PipelineGraph,
  PipelineNode,
  PortValueType,
} from '../types/index.js';
import { ModuleRegistry, defaultModuleRegistry } from '../modules/registry.js';
import { sanitizePipelineId } from '../infra/paths.js';
import { extractReferencedPipelines } from './variableResolver.js';

function normalizePipelineIdSafe(rawId?: string): string {
  if (!rawId) return '';
  try {
    return sanitizePipelineId(rawId);
  } catch {
    return rawId.trim().toLowerCase();
  }
}

function arePortsCompatible(src: PortValueType, dst: PortValueType): boolean {
  if (src === 'any' || dst === 'any') return true;
  if (src === dst) return true;
  if (dst === 'string' && (src === 'script' || src === 'number' || src === 'boolean')) return true;
  if (dst === 'script' && src === 'string') return true;
  if (dst === 'array' && (src === 'asset_list' || src === 'json')) return true;
  if (dst === 'asset_list' && (src === 'array' || src === 'asset_ref')) return true;
  if (dst === 'json') return true;
  return false;
}

function topologicalSortScope(
  nodes: PipelineNode[],
  edges: PipelineGraph['edges'],
): { order: string[]; cycleNodes: string[] } {
  const nodeIds = new Set(nodes.map((n) => n.id));
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();

  for (const n of nodes) {
    inDegree.set(n.id, 0);
    adj.set(n.id, []);
  }

  for (const e of edges) {
    if (!nodeIds.has(e.source) || !nodeIds.has(e.target)) continue;
    adj.get(e.source)!.push(e.target);
    inDegree.set(e.target, (inDegree.get(e.target) || 0) + 1);
  }

  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }

  const order: string[] = [];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    order.push(curr);
    for (const next of adj.get(curr) || []) {
      const nextDeg = (inDegree.get(next) || 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) queue.push(next);
    }
  }

  const cycleNodes = nodes.map((n) => n.id).filter((id) => !order.includes(id));
  return { order, cycleNodes };
}

export interface CrossPipelineValidationContext {
  /** Map of all pipelines in the same project (`pipelineId -> PipelineGraph`) for cycle checking */
  siblingPipelines?: Record<string, PipelineGraph>;
}

export function validatePipelineGraph(
  graph: PipelineGraph,
  registry: ModuleRegistry = defaultModuleRegistry,
  crossCtx?: CrossPipelineValidationContext,
): GraphValidationResult {
  const errors: GraphValidationIssue[] = [];
  const warnings: GraphValidationIssue[] = [];

  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    return {
      valid: false,
      errors: [
        {
          severity: 'error',
          code: 'INVALID_GRAPH',
          message: 'Pipeline graph must contain valid `nodes` and `edges` arrays.',
        },
      ],
      warnings: [],
      topologicalOrder: [],
      referencedPipelines: [],
    };
  }

  const nodeMap = new Map<string, PipelineNode>();
  for (const node of graph.nodes) {
    if (!node.id || !node.id.trim()) {
      errors.push({
        severity: 'error',
        code: 'MISSING_NODE_ID',
        message: 'Every node must have a non-empty `id`.',
      });
      continue;
    }
    if (nodeMap.has(node.id)) {
      errors.push({
        severity: 'error',
        code: 'DUPLICATE_NODE_ID',
        nodeId: node.id,
        message: `Duplicate node id "${node.id}".`,
      });
      continue;
    }
    nodeMap.set(node.id, node);

    const def = registry.get(node.type);
    if (!def) {
      errors.push({
        severity: 'error',
        code: 'UNKNOWN_NODE_TYPE',
        nodeId: node.id,
        message: `Unknown node type "${node.type}".`,
      });
    }
  }

  // Validate container parentId references
  for (const node of graph.nodes) {
    if (node.parentId) {
      if (node.parentId === node.id) {
        errors.push({
          severity: 'error',
          code: 'SELF_PARENT_CONTAINER',
          nodeId: node.id,
          message: `Node "${node.id}" cannot set parentId to itself.`,
        });
        continue;
      }
      const parent = nodeMap.get(node.parentId);
      if (!parent) {
        errors.push({
          severity: 'error',
          code: 'MISSING_PARENT_CONTAINER',
          nodeId: node.id,
          message: `Node "${node.id}" references missing parent container "${node.parentId}".`,
        });
      } else {
        const parentDef = registry.get(parent.type);
        if (!parentDef?.meta.isContainer) {
          errors.push({
            severity: 'error',
            code: 'INVALID_PARENT_CONTAINER',
            nodeId: node.id,
            message: `Parent "${node.parentId}" (${parent.type}) is not a container node.`,
          });
        }
        if (parent.parentId) {
          errors.push({
            severity: 'error',
            code: 'NESTED_CONTAINER_UNSUPPORTED',
            nodeId: node.id,
            message: `Nested Iterator containers are not supported (parent "${parent.id}" is already nested).`,
          });
        }
      }
      const nodeDef = registry.get(node.type);
      if (nodeDef?.meta.isContainer) {
        errors.push({
          severity: 'error',
          code: 'NESTED_CONTAINER_UNSUPPORTED',
          nodeId: node.id,
          message: `Container node "${node.id}" (${node.type}) cannot be nested inside another Iterator container.`,
        });
      }
      if (node.type === 'control.start' || node.type === 'control.end') {
        errors.push({
          severity: 'error',
          code: 'INVALID_SUBFLOW_NODE',
          nodeId: node.id,
          message: `Start/End nodes cannot be placed inside an Iterator sub-flow container.`,
        });
      }
    }
  }

  // Validate edges
  const seenEdgeKeys = new Set<string>();
  for (const edge of graph.edges) {
    const src = nodeMap.get(edge.source);
    const dst = nodeMap.get(edge.target);
    if (!src || !dst) {
      errors.push({
        severity: 'error',
        code: 'DANGLING_EDGE',
        edgeId: edge.id,
        message: `Edge "${edge.id}" references missing source "${edge.source}" or target "${edge.target}".`,
      });
      continue;
    }
    if (edge.source === edge.target) {
      errors.push({
        severity: 'error',
        code: 'SELF_LOOP',
        edgeId: edge.id,
        nodeId: edge.source,
        message: `Node "${edge.source}" cannot connect to itself.`,
      });
      continue;
    }
    if ((src.parentId || '') !== (dst.parentId || '')) {
      errors.push({
        severity: 'error',
        code: 'CROSS_SUBFLOW_EDGE',
        edgeId: edge.id,
        message: `Edge "${edge.id}" crosses Iterator container boundary (${src.id} -> ${dst.id}). Connect edges to the Iterator container instead.`,
      });
      continue;
    }

    const dupKey = `${edge.source}:${edge.sourceHandle || ''}->${edge.target}:${edge.targetHandle || ''}`;
    if (seenEdgeKeys.has(dupKey)) {
      warnings.push({
        severity: 'warning',
        code: 'DUPLICATE_EDGE',
        edgeId: edge.id,
        message: `Duplicate connection between "${edge.source}" and "${edge.target}".`,
      });
    }
    seenEdgeKeys.add(dupKey);

    // Check explicit handle port compatibility
    const srcDef = registry.get(src.type);
    const dstDef = registry.get(dst.type);
    if (srcDef && dstDef && edge.sourceHandle && edge.targetHandle) {
      const srcPort = srcDef.meta.outputs.find((p) => p.key === edge.sourceHandle);
      const dstPort = dstDef.meta.inputs.find((p) => p.key === edge.targetHandle);
      if (srcPort && dstPort && !arePortsCompatible(srcPort.type, dstPort.type)) {
        warnings.push({
          severity: 'warning',
          code: 'PORT_TYPE_MISMATCH',
          edgeId: edge.id,
          message: `Port type mismatch: "${src.label}.${srcPort.key}" (${srcPort.type}) -> "${dst.label}.${dstPort.key}" (${dstPort.type}).`,
          suggestion: 'Use explicit variable expression binding or connect compatible ports.',
        });
      }
    }
  }

  // Check top-level DAG acyclicity
  const topNodes = graph.nodes.filter((n) => !n.parentId);
  const topEdges = graph.edges.filter((e) => {
    const s = nodeMap.get(e.source);
    const t = nodeMap.get(e.target);
    return s && t && !s.parentId && !t.parentId;
  });
  const topSort = topologicalSortScope(topNodes, topEdges);
  if (topSort.cycleNodes.length > 0) {
    errors.push({
      severity: 'error',
      code: 'CYCLE_DETECTED',
      message: `Pipeline graph contains a cycle involving nodes: ${topSort.cycleNodes.join(', ')}.`,
      suggestion: 'Remove the backward edge so the workflow remains a valid DAG.',
    });
  }

  // Check each Iterator container's child sub-DAG acyclicity
  for (const container of topNodes) {
    const def = registry.get(container.type);
    if (!def?.meta.isContainer) continue;
    const childNodes = graph.nodes.filter((n) => n.parentId === container.id);
    if (childNodes.length === 0) {
      warnings.push({
        severity: 'warning',
        code: 'EMPTY_ITERATOR_CONTAINER',
        nodeId: container.id,
        message: `Iterator container "${container.label}" has no child nodes inside it.`,
      });
      continue;
    }
    const childIds = new Set(childNodes.map((n) => n.id));
    const childEdges = graph.edges.filter((e) => childIds.has(e.source) && childIds.has(e.target));
    const subSort = topologicalSortScope(childNodes, childEdges);
    if (subSort.cycleNodes.length > 0) {
      errors.push({
        severity: 'error',
        code: 'SUBFLOW_CYCLE_DETECTED',
        nodeId: container.id,
        message: `Iterator "${container.label}" sub-flow contains a cycle involving: ${subSort.cycleNodes.join(', ')}.`,
      });
    }
  }

  if (!topNodes.some((n) => n.type === 'control.start')) {
    warnings.push({
      severity: 'warning',
      code: 'NO_START_NODE',
      message: 'Pipeline has no Start node; root nodes with zero incoming edges will execute directly.',
    });
  }

  // Cross-pipeline dependency & cycle detection (case-insensitive via sanitizePipelineId)
  const currentGraphId = normalizePipelineIdSafe(graph.id);
  const referencedPipelines = extractReferencedPipelines(graph);
  if (currentGraphId && referencedPipelines.includes(currentGraphId)) {
    errors.push({
      severity: 'error',
      code: 'CROSS_PIPELINE_CYCLE',
      message: `Pipeline "${graph.id}" cannot reference its own outputs ({{pipeline.${currentGraphId}...}}).`,
      suggestion: 'Use local {{nodeId.outputKey}} expressions instead of self pipeline references.',
    });
  }
  if (crossCtx?.siblingPipelines && referencedPipelines.length > 0) {
    const allGraphs: Record<string, PipelineGraph> = {};
    for (const [key, siblingGraph] of Object.entries(crossCtx.siblingPipelines)) {
      const normalizedKey = normalizePipelineIdSafe(key || siblingGraph?.id);
      if (normalizedKey) {
        allGraphs[normalizedKey] = siblingGraph;
      }
    }
    if (currentGraphId) {
      allGraphs[currentGraphId] = graph;
    }

    for (const refId of referencedPipelines) {
      if (currentGraphId && refId === currentGraphId) continue;
      if (!allGraphs[refId]) {
        warnings.push({
          severity: 'warning',
          code: 'MISSING_REFERENCED_PIPELINE',
          message: `Cross-pipeline reference points to unknown pipeline "${refId}".`,
        });
      }
    }

    // DFS cycle detection across pipelines
    const visited = new Set<string>();
    const stack = new Set<string>();
    const dfs = (pid: string, trail: string[]): string[] | null => {
      visited.add(pid);
      stack.add(pid);
      const g = allGraphs[pid];
      if (g) {
        for (const dep of extractReferencedPipelines(g)) {
          if (stack.has(dep)) {
            return [...trail, dep];
          }
          if (!visited.has(dep) && allGraphs[dep]) {
            const found = dfs(dep, [...trail, dep]);
            if (found) return found;
          }
        }
      }
      stack.delete(pid);
      return null;
    };

    if (currentGraphId && !referencedPipelines.includes(currentGraphId)) {
      const cycle = dfs(currentGraphId, [currentGraphId]);
      if (cycle) {
        errors.push({
          severity: 'error',
          code: 'CROSS_PIPELINE_CYCLE',
          message: `Cross-pipeline reference cycle detected: ${cycle.join(' -> ')}.`,
          suggestion: 'Break the circular {{pipeline.<id>...}} reference between pipelines.',
        });
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    topologicalOrder: topSort.order,
    referencedPipelines,
  };
}
