import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  AssetKind,
  AssetManifestItem,
  AssetThumbInfo,
  AssetsManifest,
} from '../../types/index.js';
import { ProjectPaths, ensureProjectDirs, toPosixPath } from '../../infra/paths.js';
import { runFfmpeg, runFfprobe } from '../../infra/ffmpeg.js';

const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v']);
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.bmp']);
const AUDIO_EXTS = new Set(['.mp3', '.wav', '.m4a', '.ogg', '.aac', '.flac']);

function classifyAsset(relativePath: string): AssetKind {
  const lower = relativePath.toLowerCase();
  const ext = path.extname(lower);
  if (lower.startsWith('assets/logos/') && IMAGE_EXTS.has(ext)) return 'logo';
  if (lower.startsWith('assets/lottie/') && ext === '.json') return 'lottie';
  if (VIDEO_EXTS.has(ext)) return 'video';
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (AUDIO_EXTS.has(ext)) return 'audio';
  if (ext === '.json') return 'lottie';
  return 'other';
}

function walkFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results.sort();
}

function parseFrameRate(raw?: string): number | undefined {
  if (!raw || raw === '0/0') return undefined;
  const [numStr, denStr] = raw.split('/');
  const num = Number(numStr);
  const den = Number(denStr || '1');
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return undefined;
  return Number((num / den).toFixed(2));
}

export interface InspectOptions {
  thumbsPerVideo?: number;
  thumbWidth?: number;
}

const projectInspectLocks = new Map<string, Promise<unknown>>();

function withProjectInspectLock<T>(projectRoot: string, task: () => Promise<T>): Promise<T> {
  const key = path.resolve(projectRoot);
  const prev = projectInspectLocks.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(task);
  projectInspectLocks.set(key, next);
  next.finally(() => {
    if (projectInspectLocks.get(key) === next) {
      projectInspectLocks.delete(key);
    }
  });
  return next;
}

export async function inspectProjectAssets(
  paths: ProjectPaths,
  options: InspectOptions = {},
  ffmpegCustom?: { ffmpegPath?: string; ffprobePath?: string },
  onProgress?: (progress: number, message: string) => void,
  abortSignal?: AbortSignal,
): Promise<AssetsManifest> {
  if (abortSignal?.aborted) {
    throw new Error('Pipeline run cancelled');
  }
  return withProjectInspectLock(paths.root, () =>
    inspectProjectAssetsUnlocked(paths, options, ffmpegCustom, onProgress, abortSignal),
  );
}

async function inspectProjectAssetsUnlocked(
  paths: ProjectPaths,
  options: InspectOptions = {},
  ffmpegCustom?: { ffmpegPath?: string; ffprobePath?: string },
  onProgress?: (progress: number, message: string) => void,
  abortSignal?: AbortSignal,
): Promise<AssetsManifest> {
  if (abortSignal?.aborted) {
    throw new Error('Pipeline run cancelled');
  }
  ensureProjectDirs(paths);

  const rawThumbs =
    options.thumbsPerVideo === undefined ||
    options.thumbsPerVideo === null ||
    typeof options.thumbsPerVideo === 'boolean' ||
    (typeof options.thumbsPerVideo === 'string' && String(options.thumbsPerVideo).trim() === '')
      ? 6
      : Number(options.thumbsPerVideo);
  const thumbsPerVideo = Number.isFinite(rawThumbs) ? Math.max(2, Math.min(16, Math.floor(rawThumbs))) : 6;
  const rawWidth =
    options.thumbWidth === undefined ||
    options.thumbWidth === null ||
    typeof options.thumbWidth === 'boolean' ||
    (typeof options.thumbWidth === 'string' && String(options.thumbWidth).trim() === '')
      ? 480
      : Number(options.thumbWidth);
  const thumbWidth = Number.isFinite(rawWidth) ? Math.max(120, Math.min(1920, Math.floor(rawWidth))) : 480;
  const files = walkFiles(paths.assetsDir);
  const items: AssetManifestItem[] = [];

  onProgress?.(0.05, `正在扫描素材目录 (${files.length} 个文件)...`);

  for (let i = 0; i < files.length; i++) {
    if (abortSignal?.aborted) {
      throw new Error('Pipeline run cancelled');
    }
    const file = files[i];
    const stat = fs.statSync(file);
    const relativePath = toPosixPath(path.relative(paths.root, file));
    const kind = classifyAsset(relativePath);
    const id = relativePath.replace(/[^a-zA-Z0-9_-]/g, '_');

    const item: AssetManifestItem = {
      id,
      name: path.basename(file),
      relativePath,
      kind,
      sizeBytes: stat.size,
      modifiedAt: stat.mtime.toISOString(),
    };

    const pct = 0.08 + (i / Math.max(1, files.length)) * 0.85;
    onProgress?.(pct, `探测素材: ${relativePath}`);

    if (kind === 'video' || kind === 'audio' || (kind === 'image' && !file.endsWith('.svg'))) {
      try {
        const { stdout } = await runFfprobe(
          [
            '-v',
            'quiet',
            '-print_format',
            'json',
            '-show_format',
            '-show_streams',
            file,
          ],
          ffmpegCustom,
          abortSignal,
        );
        const probe = JSON.parse(stdout) as {
          format?: { duration?: string };
          streams?: Array<{
            codec_type?: string;
            codec_name?: string;
            width?: number;
            height?: number;
            avg_frame_rate?: string;
            r_frame_rate?: string;
            duration?: string;
          }>;
        };

        const videoStream = probe.streams?.find((s) => s.codec_type === 'video');
        const audioStream = probe.streams?.find((s) => s.codec_type === 'audio');

        if (videoStream) {
          item.width = videoStream.width;
          item.height = videoStream.height;
          item.codec = videoStream.codec_name;
          item.fps = parseFrameRate(videoStream.avg_frame_rate || videoStream.r_frame_rate);
        }
        if (audioStream) {
          item.audioCodec = audioStream.codec_name;
        }
        const dur = Number(probe.format?.duration || videoStream?.duration || audioStream?.duration);
        if (Number.isFinite(dur) && dur > 0) {
          item.durationSec = Number(dur.toFixed(3));
        }
      } catch (err) {
        if (abortSignal?.aborted) {
          throw err;
        }
        // Keep basic file metadata if ffprobe fails on uncommon format
      }
    }

    // Extract uniform video keyframe thumbnails for fast storyboard timing & zoom box selection
    if (kind === 'video' && item.durationSec && item.durationSec > 0.1) {
      const thumbSubDir = path.join(paths.thumbsDir, id);
      fs.mkdirSync(thumbSubDir, { recursive: true });
      const thumbs: AssetThumbInfo[] = [];

      for (let t = 0; t < thumbsPerVideo; t++) {
        if (abortSignal?.aborted) {
          throw new Error('Pipeline run cancelled');
        }
        const ratio = thumbsPerVideo === 1 ? 0 : t / (thumbsPerVideo - 1);
        const timeSec = Number(
          Math.min(Math.max(0, item.durationSec - 0.08), ratio * item.durationSec).toFixed(2),
        );
        const outName = `thumb_${String(t).padStart(2, '0')}_${Math.round(timeSec * 1000)}ms.jpg`;
        const outPath = path.join(thumbSubDir, outName);
        try {
          const thumbFresh =
            fs.existsSync(outPath) &&
            fs.statSync(outPath).size > 0 &&
            fs.statSync(outPath).mtimeMs >= stat.mtimeMs;
          if (!thumbFresh) {
            await runFfmpeg(
              [
                '-y',
                '-ss',
                String(timeSec),
                '-i',
                file,
                '-frames:v',
                '1',
                '-vf',
                `scale=${thumbWidth}:-1`,
                '-q:v',
                '3',
                outPath,
              ],
              ffmpegCustom,
              abortSignal,
            );
          }
          if (fs.existsSync(outPath)) {
            thumbs.push({
              timeSec,
              relativePath: toPosixPath(path.relative(paths.root, outPath)),
            });
          }
        } catch (err) {
          if (abortSignal?.aborted) {
            throw err;
          }
          // Skip individual frame extraction errors
        }
      }
      item.thumbs = thumbs;
    }

    items.push(item);
  }

  if (abortSignal?.aborted) {
    throw new Error('Pipeline run cancelled');
  }

  const manifest: AssetsManifest = {
    version: '1.0.0',
    scannedAt: new Date().toISOString(),
    projectSlug: paths.slug,
    assets: items,
  };

  const tmpManifest = `${paths.assetsManifestFile}.tmp-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmpManifest, JSON.stringify(manifest, null, 2), 'utf8');
    fs.renameSync(tmpManifest, paths.assetsManifestFile);
  } finally {
    if (fs.existsSync(tmpManifest)) {
      try {
        fs.unlinkSync(tmpManifest);
      } catch {
        // ignore
      }
    }
  }
  onProgress?.(1, `素材扫描完成：共 ${items.length} 个资源`);
  return manifest;
}
