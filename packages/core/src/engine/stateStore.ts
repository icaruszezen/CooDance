import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  PipelineGraph,
  PipelineRunRecord,
  PipelineState,
} from '../types/index.js';
import { PipelinePaths, ensurePipelineDirs } from '../infra/paths.js';

const MAX_PERSISTED_RUNS = 30;

function atomicWriteFileSync(filePath: string, content: string): void {
  const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    let lastErr: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        fs.renameSync(tmpPath, filePath);
        lastErr = undefined;
        break;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if ((code === 'EPERM' || code === 'EBUSY') && attempt < 2) {
          lastErr = err;
          continue;
        }
        throw err;
      }
    }
    if (lastErr) throw lastErr;
  } finally {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup error
      }
    }
  }
}

export function createInitialPipelineState(graph: PipelineGraph): PipelineState {
  const nodeStates: PipelineState['nodeStates'] = {};
  for (const node of graph.nodes) {
    nodeStates[node.id] = {
      nodeId: node.id,
      status: 'idle',
    };
  }
  return {
    pipelineId: graph.id,
    updatedAt: new Date().toISOString(),
    status: 'idle',
    nodeStates,
  };
}

export function loadPipelineState(
  pipelinePaths: PipelinePaths,
  graph?: PipelineGraph,
): PipelineState {
  if (fs.existsSync(pipelinePaths.stateFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(pipelinePaths.stateFile, 'utf8')) as PipelineState;
      if (parsed && typeof parsed === 'object' && parsed.nodeStates) {
        if (graph) {
          const validIds = new Set(graph.nodes.map((n) => n.id));
          for (const existingId of Object.keys(parsed.nodeStates)) {
            if (!validIds.has(existingId)) {
              delete parsed.nodeStates[existingId];
            }
          }
          for (const node of graph.nodes) {
            if (!parsed.nodeStates[node.id]) {
              parsed.nodeStates[node.id] = { nodeId: node.id, status: 'idle' };
            }
          }
        }
        return parsed;
      }
    } catch {
      // Fall through to default state
    }
  }
  return graph
    ? createInitialPipelineState(graph)
    : {
        pipelineId: pipelinePaths.pipelineId,
        updatedAt: new Date().toISOString(),
        status: 'idle',
        nodeStates: {},
      };
}

export function savePipelineState(pipelinePaths: PipelinePaths, state: PipelineState): void {
  ensurePipelineDirs(pipelinePaths);
  const next: PipelineState = {
    ...state,
    updatedAt: new Date().toISOString(),
  };
  atomicWriteFileSync(pipelinePaths.stateFile, JSON.stringify(next, null, 2));
}

export function savePipelineRunRecord(
  pipelinePaths: PipelinePaths,
  record: PipelineRunRecord,
): void {
  ensurePipelineDirs(pipelinePaths);
  const safeId = path.basename(record.runId);
  const filePath = path.join(pipelinePaths.runsDir, `${safeId}.json`);
  atomicWriteFileSync(filePath, JSON.stringify(record, null, 2));

  // Prune old run files cleanly
  try {
    const files: Array<{ name: string; mtime: number }> = [];
    for (const name of fs.readdirSync(pipelinePaths.runsDir)) {
      if (!name.endsWith('.json')) continue;
      try {
        files.push({
          name,
          mtime: fs.statSync(path.join(pipelinePaths.runsDir, name)).mtimeMs,
        });
      } catch {
        // skip concurrently removed file
      }
    }
    files.sort((a, b) => b.mtime - a.mtime);
    for (const stale of files.slice(MAX_PERSISTED_RUNS)) {
      try {
        fs.unlinkSync(path.join(pipelinePaths.runsDir, stale.name));
      } catch {
        // ignore already deleted
      }
    }
  } catch {
    // non-fatal
  }
}

export function loadPipelineRunRecord(
  pipelinePaths: PipelinePaths,
  runId: string,
): PipelineRunRecord | null {
  const safeId = path.basename(runId);
  const filePath = path.join(pipelinePaths.runsDir, `${safeId}.json`);
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as PipelineRunRecord;
  } catch {
    return null;
  }
}

export function listPipelineRunRecords(
  pipelinePaths: PipelinePaths,
  limit = 20,
): PipelineRunRecord[] {
  if (!fs.existsSync(pipelinePaths.runsDir)) return [];
  const files: Array<{ full: string; mtime: number }> = [];
  for (const name of fs.readdirSync(pipelinePaths.runsDir)) {
    if (!name.endsWith('.json')) continue;
    const full = path.join(pipelinePaths.runsDir, name);
    try {
      files.push({ full, mtime: fs.statSync(full).mtimeMs });
    } catch {
      // skip concurrently pruned file
    }
  }
  const recent = files.sort((a, b) => b.mtime - a.mtime).slice(0, limit);

  const records: PipelineRunRecord[] = [];
  for (const f of recent) {
    try {
      records.push(JSON.parse(fs.readFileSync(f.full, 'utf8')) as PipelineRunRecord);
    } catch {
      // skip invalid file
    }
  }
  return records;
}
