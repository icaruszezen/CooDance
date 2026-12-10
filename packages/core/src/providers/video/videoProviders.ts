import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AppSettings } from '../../types/index.js';
import { runFfmpeg } from '../../infra/ffmpeg.js';
import { VideoGenOutput, VideoGenRequest } from '../types.js';

function readJsonPath(obj: unknown, dotPath: string): unknown {
  if (!dotPath) return undefined;
  const parts = dotPath.split('.').filter(Boolean);
  let curr: unknown = obj;
  for (const part of parts) {
    if (curr === null || curr === undefined) return undefined;
    if (Array.isArray(curr)) {
      const idx = Number(part);
      curr = Number.isInteger(idx) ? curr[idx] : undefined;
    } else if (typeof curr === 'object') {
      curr = (curr as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return curr;
}

function dimensionsForAspect(aspectRatio?: '16:9' | '9:16' | '1:1'): { width: number; height: number } {
  if (aspectRatio === '9:16') return { width: 720, height: 1280 };
  if (aspectRatio === '1:1') return { width: 768, height: 768 };
  return { width: 1280, height: 720 };
}

function combineAbortAndTimeout(abortSignal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeoutSig = AbortSignal.timeout(timeoutMs);
  return abortSignal ? AbortSignal.any([abortSignal, timeoutSig]) : timeoutSig;
}

/**
 * Generates a real playable H.264 MP4 procedural motion clip with FFmpeg when no Video Gen API
 * key is configured, ensuring AI video pipelines work offline end-to-end.
 */
export async function generateLocalFallbackVideo(
  outputPath: string,
  request: VideoGenRequest,
  ffmpegCustom?: { ffmpegPath?: string; ffprobePath?: string },
  abortSignal?: AbortSignal,
): Promise<VideoGenOutput> {
  if (abortSignal?.aborted) {
    throw new Error('Pipeline run cancelled');
  }
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const durationSec = Math.max(2, Math.min(15, request.durationSec ?? 4));
  const fps = request.fps ?? 30;
  const { width, height } = dimensionsForAspect(request.aspectRatio);
  const hash = crypto.createHash('sha256').update(request.prompt || 'coodance-video').digest('hex');
  const hexBase = hash.slice(0, 6);
  // Keep color dark & cinematic
  const r = Math.min(64, parseInt(hexBase.slice(0, 2), 16) % 56 + 16);
  const g = Math.min(72, parseInt(hexBase.slice(2, 4), 16) % 56 + 20);
  const b = Math.min(96, parseInt(hexBase.slice(4, 6), 16) % 68 + 28);
  const bgHex = `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;

  const tmpOut = `${outputPath}.tmp-${crypto.randomBytes(4).toString('hex')}.mp4`;
  try {
    await runFfmpeg(
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        `color=c=${bgHex}:s=${width}x${height}:r=${fps}:d=${durationSec}`,
        '-vf',
        `drawbox=x=32:y=32:w=${width - 64}:h=${height - 64}:color=white@0.12:t=2,drawbox=x='mod(t*180,${width})':y=${Math.round(height * 0.48)}:w=${Math.round(width * 0.28)}:h=6:color=#d99b26@0.85:t=fill`,
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        tmpOut,
      ],
      ffmpegCustom,
      abortSignal,
    );
    if (abortSignal?.aborted) {
      throw new Error('Pipeline run cancelled');
    }
    fs.renameSync(tmpOut, outputPath);
  } finally {
    if (fs.existsSync(tmpOut)) {
      try {
        fs.unlinkSync(tmpOut);
      } catch {
        // ignore cleanup error
      }
    }
  }

  return {
    filePath: outputPath,
    adapterUsed: 'local-fallback',
    modelUsed: 'coodance-ffmpeg-motion',
    durationSec,
    isFallback: true,
    note: '未配置 AI 生视频密钥或选择离线模式，已使用 FFmpeg 生成动态演示视频片段。',
  };
}

async function downloadFile(url: string, destPath: string, abortSignal?: AbortSignal): Promise<void> {
  const res = await fetch(url, { signal: combineAbortAndTimeout(abortSignal, 120_000) });
  if (!res.ok) {
    throw new Error(`Failed to download generated video (HTTP ${res.status})`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const tmpDest = `${destPath}.tmp-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmpDest, buf);
    fs.renameSync(tmpDest, destPath);
  } finally {
    if (fs.existsSync(tmpDest)) {
      try {
        fs.unlinkSync(tmpDest);
      } catch {
        // ignore
      }
    }
  }
}

async function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new Error('Pipeline run cancelled');
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Pipeline run cancelled'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function runVolcArkVideoGen(
  settings: AppSettings,
  request: VideoGenRequest,
  outputPath: string,
  onProgress?: (progress: number, msg: string) => void,
  abortSignal?: AbortSignal,
): Promise<VideoGenOutput> {
  const cfg = settings.aiMedia.video.volcArk;
  const baseUrl = (cfg.baseUrl || 'https://ark.cn-beijing.volces.com/api/v3').replace(/\/+$/, '');
  const model = request.model?.trim() || cfg.model || 'doubao-seedance-1-0-lite-t2v-250428';
  const durationSec = Math.max(3, Math.min(10, request.durationSec ?? 5));

  const content: Array<Record<string, unknown>> = [
    {
      type: 'text',
      text: `${request.prompt} --ratio ${request.aspectRatio || '16:9'} --dur ${durationSec}`,
    },
  ];

  if (request.referenceImagePath && fs.existsSync(request.referenceImagePath)) {
    const ext = path.extname(request.referenceImagePath).toLowerCase().replace('.', '') || 'png';
    const mime =
      ext === 'jpg' || ext === 'jpeg'
        ? 'image/jpeg'
        : ext === 'svg'
          ? 'image/svg+xml'
          : `image/${ext}`;
    const b64 = fs.readFileSync(request.referenceImagePath).toString('base64');
    content.push({
      type: 'image_url',
      image_url: { url: `data:${mime};base64,${b64}` },
    });
  }

  onProgress?.(0.1, `正在向火山方舟 (${model}) 提交生视频任务...`);

  const submitRes = await fetch(`${baseUrl}/contents/generations/tasks`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey.trim()}`,
    },
    body: JSON.stringify({ model, content }),
    signal: combineAbortAndTimeout(abortSignal, 60_000),
  });

  if (!submitRes.ok) {
    const errText = await submitRes.text();
    throw new Error(`Volcengine Ark Video submit HTTP ${submitRes.status}: ${errText.slice(0, 320)}`);
  }

  const submitted = (await submitRes.json()) as { id?: string };
  const taskId = submitted.id;
  if (!taskId) {
    throw new Error('Volcengine Ark Video API did not return task id.');
  }

  const maxPolls = 90;
  for (let attempt = 1; attempt <= maxPolls; attempt++) {
    await sleepWithAbort(3000, abortSignal);
    const pollRes = await fetch(`${baseUrl}/contents/generations/tasks/${encodeURIComponent(taskId)}`, {
      headers: { Authorization: `Bearer ${cfg.apiKey.trim()}` },
      signal: combineAbortAndTimeout(abortSignal, 30_000),
    });
    if (!pollRes.ok) {
      throw new Error(`Volcengine Ark Video poll HTTP ${pollRes.status}`);
    }
    const taskData = (await pollRes.json()) as Record<string, unknown>;
    const status = String(taskData.status || '').toLowerCase();
    onProgress?.(Math.min(0.88, 0.15 + (attempt / maxPolls) * 0.72), `AI 生视频轮询中 (${status || 'running'}) #${attempt}`);

    if (status === 'succeeded' || status === 'completed') {
      const videoUrl = String(
        readJsonPath(taskData, 'content.video_url') ||
          readJsonPath(taskData, 'video_url') ||
          '',
      );
      if (!videoUrl) {
        throw new Error('Volcengine Ark Video task succeeded without video_url.');
      }
      onProgress?.(0.92, '正在下载 AI 生成视频...');
      await downloadFile(videoUrl, outputPath, abortSignal);
      return {
        filePath: outputPath,
        adapterUsed: 'volc-ark',
        modelUsed: model,
        durationSec,
        isFallback: false,
        note: `已通过火山方舟 (${model}) 生成并入库视频素材`,
      };
    }

    if (status === 'failed' || status === 'cancelled' || status === 'expired') {
      throw new Error(`Volcengine Ark Video task ${status}: ${JSON.stringify(taskData.error || taskData).slice(0, 260)}`);
    }
  }

  throw new Error('Volcengine Ark Video generation timed out after polling.');
}

async function runGenericAsyncRestVideoGen(
  settings: AppSettings,
  request: VideoGenRequest,
  outputPath: string,
  onProgress?: (progress: number, msg: string) => void,
  abortSignal?: AbortSignal,
): Promise<VideoGenOutput> {
  const cfg = settings.aiMedia.video.genericRest;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (cfg.apiKey.trim()) {
    headers.Authorization = `Bearer ${cfg.apiKey.trim()}`;
  }

  onProgress?.(0.1, '正在向自定义异步 REST 接口提交 AI 生视频任务...');
  const submitRes = await fetch(cfg.submitUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: request.model || cfg.model || undefined,
      prompt: request.prompt,
      duration: request.durationSec ?? 5,
      aspect_ratio: request.aspectRatio || '16:9',
    }),
    signal: combineAbortAndTimeout(abortSignal, 60_000),
  });

  if (!submitRes.ok) {
    throw new Error(`Generic Video submit HTTP ${submitRes.status}: ${(await submitRes.text()).slice(0, 280)}`);
  }

  const submitted = await submitRes.json();
  const taskId = String(readJsonPath(submitted, cfg.taskIdPath || 'id') || '');
  if (!taskId) {
    throw new Error(`Could not extract task ID at path "${cfg.taskIdPath || 'id'}".`);
  }

  const statusUrl = cfg.statusUrlTemplate.replace(/\{id\}|\{\{id\}\}/g, encodeURIComponent(taskId));
  const doneVal = (cfg.doneStatusValue || 'succeeded').toLowerCase();
  const failVal = (cfg.failedStatusValue || 'failed').toLowerCase();

  for (let attempt = 1; attempt <= 90; attempt++) {
    await sleepWithAbort(3000, abortSignal);
    const pollRes = await fetch(statusUrl, {
      headers,
      signal: combineAbortAndTimeout(abortSignal, 30_000),
    });
    if (!pollRes.ok) {
      throw new Error(`Generic Video poll HTTP ${pollRes.status}`);
    }
    const body = await pollRes.json();
    const status = String(readJsonPath(body, cfg.statusPath || 'status') || '').toLowerCase();
    onProgress?.(Math.min(0.88, 0.15 + attempt * 0.02), `异步生视频轮询中 (${status}) #${attempt}`);

    if (status === doneVal) {
      const videoUrl = String(readJsonPath(body, cfg.videoUrlPath || 'content.video_url') || '');
      if (!videoUrl) {
        throw new Error(`Video URL not found at path "${cfg.videoUrlPath}".`);
      }
      onProgress?.(0.92, '正在下载生成视频...');
      await downloadFile(videoUrl, outputPath, abortSignal);
      return {
        filePath: outputPath,
        adapterUsed: 'generic-async-rest',
        modelUsed: request.model || cfg.model || 'custom-rest',
        durationSec: request.durationSec ?? 5,
        isFallback: false,
        note: '已通过自定义异步 REST 接口生成并入库视频素材',
      };
    }

    if (status === failVal || status === 'error') {
      throw new Error(`Generic Video task failed: ${JSON.stringify(body).slice(0, 260)}`);
    }
  }

  throw new Error('Generic Video generation timed out.');
}

export async function generateAiVideo(
  settings: AppSettings,
  request: VideoGenRequest,
  outputPath: string,
  onProgress?: (progress: number, msg: string) => void,
  abortSignal?: AbortSignal,
): Promise<VideoGenOutput> {
  if (abortSignal?.aborted) {
    throw new Error('Pipeline run cancelled');
  }
  const adapter = request.adapter || settings.aiMedia.video.defaultAdapter || 'volc-ark';

  if (adapter === 'local-fallback') {
    onProgress?.(0.35, '使用离线 FFmpeg 生成动态视频片段...');
    return generateLocalFallbackVideo(outputPath, request, settings.ffmpeg, abortSignal);
  }

  if (adapter === 'volc-ark') {
    if (!settings.aiMedia.video.volcArk.apiKey.trim()) {
      onProgress?.(0.3, '未配置火山方舟 Seedance API Key，自动降级为本地 FFmpeg 动态演示视频。');
      return generateLocalFallbackVideo(outputPath, request, settings.ffmpeg, abortSignal);
    }
    return runVolcArkVideoGen(settings, request, outputPath, onProgress, abortSignal);
  }

  if (adapter === 'generic-async-rest') {
    if (!settings.aiMedia.video.genericRest.submitUrl.trim()) {
      onProgress?.(0.3, '未配置自定义生视频 Submit URL，自动降级为本地 FFmpeg 动态演示视频。');
      return generateLocalFallbackVideo(outputPath, request, settings.ffmpeg, abortSignal);
    }
    return runGenericAsyncRestVideoGen(settings, request, outputPath, onProgress, abortSignal);
  }

  return generateLocalFallbackVideo(outputPath, request, settings.ffmpeg, abortSignal);
}
