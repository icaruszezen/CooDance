import type { NodeModuleMetaDto, PipelineEdgeDto, PipelineNodeDto } from '../../api';

export interface FileChangedEventLike {
  projectSlug: string;
  pipelineId?: string;
  relativePath: string;
}

export function shouldReloadWorkspaceForFileEvent(
  fileEv: FileChangedEventLike,
  activeSlug: string | null,
  activePipelineId: string | null,
): boolean {
  if (!activeSlug || !activePipelineId) return false;
  if (fileEv.projectSlug !== activeSlug) return false;
  return !fileEv.pipelineId || fileEv.pipelineId === activePipelineId;
}

export type CanvasConnectionCheckResult =
  | { ok: true; srcNode: PipelineNodeDto; dstNode: PipelineNodeDto }
  | { ok: false; reason: 'missing' | 'self-loop' | 'cross-subflow' };

export function validateCanvasConnection(
  nodes: PipelineNodeDto[],
  source?: string | null,
  target?: string | null,
): CanvasConnectionCheckResult {
  if (!source || !target) {
    return { ok: false, reason: 'missing' };
  }
  if (source === target) {
    return { ok: false, reason: 'self-loop' };
  }
  const srcNode = nodes.find((n) => n.id === source);
  const dstNode = nodes.find((n) => n.id === target);
  if (!srcNode || !dstNode) {
    return { ok: false, reason: 'missing' };
  }
  if ((srcNode.parentId || '') !== (dstNode.parentId || '')) {
    return { ok: false, reason: 'cross-subflow' };
  }
  return { ok: true, srcNode, dstNode };
}

export function isDuplicateCanvasEdge(
  edges: PipelineEdgeDto[],
  candidate: Pick<PipelineEdgeDto, 'source' | 'sourceHandle' | 'target' | 'targetHandle'>,
): boolean {
  return edges.some(
    (e) =>
      e.source === candidate.source &&
      e.target === candidate.target &&
      (e.sourceHandle || '') === (candidate.sourceHandle || '') &&
      (e.targetHandle || '') === (candidate.targetHandle || ''),
  );
}

export function resolveNewCanvasEdge(
  nodes: PipelineNodeDto[],
  edges: PipelineEdgeDto[],
  catalogByType: Record<string, NodeModuleMetaDto>,
  connection: { source?: string | null; sourceHandle?: string | null; target?: string | null },
): Omit<PipelineEdgeDto, 'id'> | null {
  const check = validateCanvasConnection(nodes, connection.source, connection.target);
  if (!check.ok) return null;

  const { srcNode, dstNode } = check;
  const srcMeta = catalogByType[srcNode.type];
  const dstMeta = catalogByType[dstNode.type];

  let sourceHandle: string | undefined;
  let targetHandle: string | undefined;

  if (srcNode.type === 'control.condition') {
    sourceHandle = connection.sourceHandle || 'true';
    targetHandle = undefined;
  } else if (srcMeta && dstMeta) {
    const occupiedTargets = new Set(
      edges
        .filter((e) => e.target === dstNode.id && e.targetHandle)
        .map((e) => e.targetHandle!),
    );
    const pickBestTarget = (
      candidates: Array<{ srcKey: string; dstKey: string }>,
    ): { srcKey: string; dstKey: string } | undefined =>
      candidates.find((c) => !occupiedTargets.has(c.dstKey)) || candidates[0];

    const exactMatches: Array<{ srcKey: string; dstKey: string }> = [];
    const typeMatches: Array<{ srcKey: string; dstKey: string }> = [];
    const keyMatches: Array<{ srcKey: string; dstKey: string }> = [];

    for (const out of srcMeta.outputs) {
      for (const inp of dstMeta.inputs) {
        const typeCompat = inp.type === out.type || inp.type === 'any' || out.type === 'any';
        if (inp.key === out.key && typeCompat) {
          exactMatches.push({ srcKey: out.key, dstKey: inp.key });
        } else if (out.type !== 'any' && inp.type === out.type) {
          typeMatches.push({ srcKey: out.key, dstKey: inp.key });
        } else if (inp.key === out.key) {
          keyMatches.push({ srcKey: out.key, dstKey: inp.key });
        }
      }
    }

    const chosen =
      pickBestTarget(exactMatches) ||
      pickBestTarget(typeMatches) ||
      pickBestTarget(keyMatches);
    if (chosen) {
      sourceHandle = chosen.srcKey;
      targetHandle = chosen.dstKey;
    }
  }

  const candidateEdge = {
    source: srcNode.id,
    sourceHandle,
    target: dstNode.id,
    targetHandle,
  };
  if (isDuplicateCanvasEdge(edges, candidateEdge)) {
    return null;
  }
  return candidateEdge;
}

export function parseSafeConcurrency(val: unknown, fallback = 2): number {
  if (val === undefined || val === null || typeof val === 'boolean') return fallback;
  if (typeof val === 'string' && val.trim() === '') return fallback;
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(8, Math.floor(n)));
}

export async function ensureGraphPersistedIfDirty<T>(
  dirty: boolean,
  persist: () => Promise<T | null>,
): Promise<boolean> {
  if (!dirty) return true;
  const saved = await persist();
  return saved !== null;
}
