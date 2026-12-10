import fs from 'node:fs';
import { PipelineGraph, PipelineNode, PipelineState, PortValueType } from '../types/index.js';
import { ProjectPaths, resolvePipelinePaths, sanitizePipelineId } from '../infra/paths.js';

function normalizePipelineIdSafe(rawId?: string): string {
  if (!rawId) return '';
  try {
    return sanitizePipelineId(rawId);
  } catch {
    return rawId.trim().toLowerCase();
  }
}

export interface VariableScope {
  nodeOutputs: Record<string, Record<string, unknown>>;
  triggerInputs: Record<string, unknown>;
  item?: unknown;
  index?: number;
  projectPaths?: ProjectPaths;
  currentPipelineId?: string;
  externalPipelineOutputsCache?: Map<string, Record<string, unknown>>;
}

const SINGLE_VAR_RE = /^\{\{\s*([^{}]+?)\s*\}\}$/;
const TEMPLATE_VAR_RE = /\{\{\s*([^{}]+?)\s*\}\}/g;

function getByDotPath(root: unknown, parts: string[]): unknown {
  let curr: unknown = root;
  for (const part of parts) {
    if (curr === null || curr === undefined) return undefined;
    if (Array.isArray(curr)) {
      const idx = Number(part);
      curr = Number.isInteger(idx) ? curr[idx] : undefined;
    } else if (typeof curr === 'object') {
      if (!Object.prototype.hasOwnProperty.call(curr, part)) return undefined;
      curr = (curr as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return curr;
}

function loadExternalPipelineOutputs(
  projectPaths: ProjectPaths,
  pipelineId: string,
  cache?: Map<string, Record<string, unknown>>,
): Record<string, unknown> {
  const safePipelineId = sanitizePipelineId(pipelineId);
  if (cache?.has(safePipelineId)) {
    return cache.get(safePipelineId)!;
  }
  const pPaths = resolvePipelinePaths(projectPaths, safePipelineId);
  const resolved: Record<string, unknown> = {};

  if (fs.existsSync(pPaths.stateFile)) {
    try {
      const state = JSON.parse(fs.readFileSync(pPaths.stateFile, 'utf8')) as PipelineState;
      if (state.finalOutputs) {
        Object.assign(resolved, state.finalOutputs);
      }
      // Also allow addressing specific nodes of another pipeline: pipeline.<id>.nodes.<nodeId>.<key>
      const nodesMap: Record<string, unknown> = {};
      for (const [nid, ns] of Object.entries(state.nodeStates || {})) {
        if (ns?.outputs) {
          nodesMap[nid] = ns.outputs;
          // Convenience rollups if finalOutputs didn't explicitly map them
          for (const [k, v] of Object.entries(ns.outputs)) {
            if (resolved[k] === undefined) {
              resolved[k] = v;
            }
          }
        }
      }
      resolved.nodes = nodesMap;
    } catch {
      // ignore corrupted state file
    }
  }

  // Fallback workspace files if state didn't cache them yet
  if (resolved.script === undefined && fs.existsSync(pPaths.scriptFile)) {
    resolved.script = fs.readFileSync(pPaths.scriptFile, 'utf8');
  }
  if (resolved.timeline === undefined && fs.existsSync(pPaths.audioTimelineFile)) {
    try {
      resolved.timeline = JSON.parse(fs.readFileSync(pPaths.audioTimelineFile, 'utf8'));
    } catch {
      // ignore
    }
  }
  if (resolved.editPlan === undefined && fs.existsSync(pPaths.editPlanFile)) {
    try {
      resolved.editPlan = JSON.parse(fs.readFileSync(pPaths.editPlanFile, 'utf8'));
    } catch {
      // ignore
    }
  }

  cache?.set(safePipelineId, resolved);
  return resolved;
}

export function resolveVariablePath(pathExpr: string, scope: VariableScope): unknown {
  const parts = pathExpr.trim().split('.').filter(Boolean);
  if (parts.length === 0) return undefined;

  const head = parts[0];

  if (head === 'item') {
    return parts.length === 1 ? scope.item : getByDotPath(scope.item, parts.slice(1));
  }

  if (head === 'index') {
    return scope.index;
  }

  if (head === 'trigger' || head === 'inputs') {
    return parts.length === 1
      ? scope.triggerInputs
      : getByDotPath(scope.triggerInputs, parts.slice(1));
  }

  if (head === 'pipeline' && parts.length >= 2) {
    if (!scope.projectPaths) {
      return undefined;
    }
    let targetPipelineId: string;
    try {
      targetPipelineId = sanitizePipelineId(parts[1]);
    } catch {
      return undefined;
    }
    const currentPipelineId = normalizePipelineIdSafe(scope.currentPipelineId);
    if (currentPipelineId && targetPipelineId === currentPipelineId) {
      return undefined;
    }
    const external = loadExternalPipelineOutputs(
      scope.projectPaths,
      targetPipelineId,
      scope.externalPipelineOutputsCache,
    );
    return parts.length === 2 ? external : getByDotPath(external, parts.slice(2));
  }

  // Direct nodeId reference: {{nodeId.outputKey...}}
  if (scope.nodeOutputs[head] !== undefined) {
    return parts.length === 1
      ? scope.nodeOutputs[head]
      : getByDotPath(scope.nodeOutputs[head], parts.slice(1));
  }

  return undefined;
}

export function resolveExpressionValue(expr: string, scope: VariableScope): unknown {
  const trimmed = expr.trim();
  const singleMatch = SINGLE_VAR_RE.exec(trimmed);
  if (singleMatch) {
    return resolveVariablePath(singleMatch[1], scope);
  }
  if (trimmed.includes('{{')) {
    return interpolateTemplateString(expr, scope);
  }
  return expr;
}

export function interpolateTemplateString(template: string, scope: VariableScope): string {
  if (!template || !template.includes('{{')) return template;
  return template.replace(TEMPLATE_VAR_RE, (_full, inner: string) => {
    const val = resolveVariablePath(inner, scope);
    if (val === undefined || val === null) return '';
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      return String(val);
    }
    try {
      return JSON.stringify(val);
    } catch {
      return '';
    }
  });
}

function collectPipelineRefsFromUnknown(val: unknown, found: Set<string>): void {
  if (typeof val === 'string') {
    for (const m of val.matchAll(TEMPLATE_VAR_RE)) {
      const inner = m[1].trim();
      const parts = inner.split('.').filter(Boolean);
      if (parts[0] === 'pipeline' && parts.length >= 2) {
        const normalized = normalizePipelineIdSafe(parts[1]);
        if (normalized) found.add(normalized);
      }
    }
    return;
  }
  if (Array.isArray(val)) {
    for (const item of val) collectPipelineRefsFromUnknown(item, found);
    return;
  }
  if (val && typeof val === 'object') {
    for (const v of Object.values(val as Record<string, unknown>)) {
      collectPipelineRefsFromUnknown(v, found);
    }
  }
}

export function extractReferencedPipelines(graph: PipelineGraph): string[] {
  const found = new Set<string>();
  for (const node of graph.nodes) {
    collectPipelineRefsFromUnknown(node.inputs, found);
    collectPipelineRefsFromUnknown(node.config, found);
  }
  return Array.from(found).sort();
}

function isRuntimeValueCompatibleWithPort(value: unknown, portType?: PortValueType): boolean {
  if (!portType || portType === 'any') return true;
  if (value === null || value === undefined) return false;
  switch (portType) {
    case 'string':
    case 'script':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'array':
      return Array.isArray(value);
    case 'asset_list':
      return (
        Array.isArray(value) ||
        (typeof value === 'object' && Array.isArray((value as Record<string, unknown>).assets))
      );
    case 'asset_ref':
      return (
        typeof value === 'string' ||
        (typeof value === 'object' &&
          typeof (value as Record<string, unknown>).relativePath === 'string')
      );
    case 'audio_timeline':
      return (
        typeof value === 'object' &&
        Array.isArray((value as Record<string, unknown>).sentences) &&
        typeof (value as Record<string, unknown>).totalDurationSec === 'number'
      );
    case 'edit_plan':
      return typeof value === 'object' && Array.isArray((value as Record<string, unknown>).scenes);
    case 'video_output':
      return (
        typeof value === 'object' &&
        typeof (value as Record<string, unknown>).outputPath === 'string'
      );
    case 'json':
      return typeof value === 'object';
    default:
      return true;
  }
}

function assignResolvedInput(
  resolved: Record<string, unknown>,
  targetKey: string,
  value: unknown,
): void {
  if (resolved[targetKey] === undefined) {
    resolved[targetKey] = value;
  } else if (Array.isArray(resolved[targetKey]) && Array.isArray(value)) {
    resolved[targetKey] = [...(resolved[targetKey] as unknown[]), ...value];
  } else if (targetKey === 'assets' && resolved.extraAssets === undefined) {
    resolved.extraAssets = value;
  } else {
    resolved[targetKey] = value;
  }
}

/**
 * Resolves a node's runtime inputs by combining:
 * 1. Incoming edges (matching explicit `sourceHandle` -> `targetHandle`, or best-effort port inference)
 * 2. Explicit `node.inputs[portKey]` variable expressions (highest priority)
 */
export function resolveNodeInputs(
  node: PipelineNode,
  graph: PipelineGraph,
  scope: VariableScope,
  expectedInputKeys: string[],
  activeEdgeIds?: Set<string>,
  expectedInputTypes?: Record<string, PortValueType>,
): Record<string, unknown> {
  const resolved: Record<string, unknown> = {};
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));

  const incomingEdges = graph.edges.filter(
    (e) => e.target === node.id && (!activeEdgeIds || activeEdgeIds.has(e.id)),
  );

  for (const edge of incomingEdges) {
    const srcOut = scope.nodeOutputs[edge.source];
    if (!srcOut) continue;

    const srcNode = nodeById.get(edge.source);
    const isGenericSource = !edge.sourceHandle || edge.sourceHandle === 'out';
    const isGenericTarget = !edge.targetHandle || edge.targetHandle === 'in';
    const isConditionBranchEdge =
      srcNode?.type === 'control.condition' &&
      (isGenericSource || edge.sourceHandle === 'true' || edge.sourceHandle === 'false');

    // Control.condition branch edges (`true`/`false`) route control flow and pass through `srcOut.value`
    // rather than injecting a boolean branch flag into unrelated untyped downstream input ports.
    if (isConditionBranchEdge && isGenericTarget) {
      if (srcOut.value === undefined || expectedInputKeys.length === 0) {
        continue;
      }
      const primaryKey = expectedInputKeys[0];
      const primaryType = expectedInputTypes?.[primaryKey];
      const primaryCompatible = primaryType
        ? isRuntimeValueCompatibleWithPort(srcOut.value, primaryType)
        : typeof srcOut.value !== 'boolean' || primaryKey === 'value';
      if (primaryCompatible) {
        assignResolvedInput(resolved, primaryKey, srcOut.value);
        continue;
      }
      if (expectedInputTypes) {
        const specificMatch = expectedInputKeys.slice(1).find((key) => {
          const portType = expectedInputTypes[key];
          return (
            portType &&
            portType !== 'any' &&
            portType !== 'string' &&
            portType !== 'script' &&
            isRuntimeValueCompatibleWithPort(srcOut.value, portType)
          );
        });
        if (specificMatch) {
          assignResolvedInput(resolved, specificMatch, srcOut.value);
        }
      }
      continue;
    }

    let value: unknown;
    let inferredFallback = false;

    if (!isGenericSource && srcOut[edge.sourceHandle!] !== undefined) {
      if (isConditionBranchEdge && !isGenericTarget) {
        const targetType = expectedInputTypes?.[edge.targetHandle!];
        if (targetType === 'boolean') {
          value = srcOut[edge.sourceHandle!];
        } else if (
          srcOut.value !== undefined &&
          isRuntimeValueCompatibleWithPort(srcOut.value, targetType)
        ) {
          value = srcOut.value;
        } else {
          continue;
        }
      } else {
        value = srcOut[edge.sourceHandle!];
      }
    } else if (!isGenericTarget && srcOut[edge.targetHandle!] !== undefined) {
      value = srcOut[edge.targetHandle!];
    } else {
      // Match shared keys between target expected inputs and source outputs
      const sharedKeys = expectedInputKeys.filter((k) => srcOut[k] !== undefined);
      if (sharedKeys.length > 0) {
        if (isGenericTarget) {
          for (const sharedKey of sharedKeys) {
            const sharedVal = srcOut[sharedKey];
            if (resolved[sharedKey] === undefined) {
              resolved[sharedKey] = sharedVal;
            } else if (Array.isArray(resolved[sharedKey]) && Array.isArray(sharedVal)) {
              resolved[sharedKey] = [...(resolved[sharedKey] as unknown[]), ...sharedVal];
            }
          }
          continue;
        }
        value = srcOut[sharedKeys[0]];
      } else if (srcNode?.type === 'control.start' && isGenericSource && isGenericTarget) {
        // Generic control-flow edge from Start without matching port names (e.g. start -> script_editor):
        // do NOT leak `start.topic` into unrelated downstream inputs.
        continue;
      } else {
        // Fallback: take primary output value only if compatible with target port
        const firstKey = Object.keys(srcOut)[0];
        value = firstKey ? srcOut[firstKey] : srcOut;
        inferredFallback = true;
      }
    }

    if (isGenericTarget && expectedInputKeys.length === 0) {
      continue;
    }

    const targetKey =
      edge.targetHandle && edge.targetHandle !== 'in'
        ? edge.targetHandle
        : expectedInputKeys[0] || 'input';

    if (
      inferredFallback &&
      expectedInputTypes &&
      !isRuntimeValueCompatibleWithPort(value, expectedInputTypes[targetKey])
    ) {
      continue;
    }

    assignResolvedInput(resolved, targetKey, value);
  }

  // Explicit variable bindings override edge inference
  if (node.inputs) {
    for (const [portKey, expr] of Object.entries(node.inputs)) {
      if (typeof expr === 'string' && expr.trim()) {
        const val = resolveExpressionValue(expr, scope);
        if (val !== undefined) {
          resolved[portKey] = val;
        }
      }
    }
  }

  return resolved;
}
