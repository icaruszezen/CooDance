import crypto from 'node:crypto';
import { AppSettings, ImageProviderAdapterId } from '../../types/index.js';
import { ImageGenOutput, ImageGenRequest } from '../types.js';

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function parseSize(size?: string): { width: number; height: number } {
  const m = /^(\d{3,4})x(\d{3,4})$/i.exec((size || '').trim());
  if (m) {
    return {
      width: Math.max(512, Math.min(2048, Number(m[1]))),
      height: Math.max(512, Math.min(2048, Number(m[2]))),
    };
  }
  return { width: 1792, height: 1024 };
}

function wrapText(text: string, maxChars: number, maxLines: number): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return ['AI Concept Visual'];
  const lines: string[] = [];
  let cursor = 0;
  while (cursor < clean.length && lines.length < maxLines) {
    lines.push(clean.slice(cursor, cursor + maxChars));
    cursor += maxChars;
  }
  if (cursor < clean.length && lines.length > 0) {
    lines[lines.length - 1] = `${lines[lines.length - 1].slice(0, -1)}…`;
  }
  return lines;
}

/**
 * High-craft deterministic SVG fallback so users without an Image Gen API key can still
 * execute the entire AI pipeline end-to-end and preview crisp themed artwork in Remotion.
 */
export function generateLocalSvgArtwork(request: ImageGenRequest): ImageGenOutput {
  const { width, height } = parseSize(request.size);
  const hash = crypto.createHash('sha256').update(request.prompt || 'coodance').digest('hex');
  const hueA = parseInt(hash.slice(0, 2), 16) % 360;
  const hueB = (hueA + 48) % 360;
  const hueC = (hueA + 165) % 360;

  const lines = wrapText(request.prompt || 'CooDance AI Visual Scene', width > height ? 34 : 20, 4);
  const titleYStart = Math.round(height * 0.44);
  const lineStep = Math.round(height * 0.068);
  const fontSize = Math.round(Math.min(width, height) * 0.048);

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="hsl(${hueA}, 34%, 11%)" />
      <stop offset="52%" stop-color="hsl(${hueB}, 32%, 15%)" />
      <stop offset="100%" stop-color="hsl(${hueC}, 26%, 9%)" />
    </linearGradient>
    <radialGradient id="orb1" cx="24%" cy="26%" r="48%">
      <stop offset="0%" stop-color="hsla(${hueA}, 85%, 60%, 0.42)" />
      <stop offset="100%" stop-color="hsla(${hueA}, 85%, 60%, 0)" />
    </radialGradient>
    <radialGradient id="orb2" cx="80%" cy="76%" r="52%">
      <stop offset="0%" stop-color="hsla(${hueC}, 82%, 58%, 0.36)" />
      <stop offset="100%" stop-color="hsla(${hueC}, 82%, 58%, 0)" />
    </radialGradient>
    <pattern id="grid" width="64" height="64" patternUnits="userSpaceOnUse">
      <path d="M 64 0 L 0 0 0 64" fill="none" stroke="rgba(255,255,255,0.055)" stroke-width="1" />
    </pattern>
  </defs>
  <rect width="100%" height="100%" fill="url(#bg)" />
  <rect width="100%" height="100%" fill="url(#grid)" />
  <rect width="100%" height="100%" fill="url(#orb1)" />
  <rect width="100%" height="100%" fill="url(#orb2)" />
  <rect x="${Math.round(width * 0.06)}" y="${Math.round(height * 0.09)}" width="${Math.round(width * 0.88)}" height="${Math.round(height * 0.82)}" rx="28" fill="rgba(12,13,18,0.52)" stroke="rgba(255,255,255,0.14)" stroke-width="2" />
  <rect x="${Math.round(width * 0.1)}" y="${Math.round(height * 0.16)}" width="240" height="40" rx="20" fill="hsla(${hueA}, 82%, 58%, 0.22)" stroke="hsla(${hueA}, 82%, 68%, 0.55)" />
  <text x="${Math.round(width * 0.1) + 22}" y="${Math.round(height * 0.16) + 26}" fill="#f4f4f5" font-family="Inter, PingFang SC, Microsoft YaHei, sans-serif" font-size="18" font-weight="600" letter-spacing="1.2">COODANCE · AI VISUAL</text>
  <text x="${Math.round(width * 0.1)}" y="${Math.round(height * 0.28)}" fill="rgba(255,255,255,0.55)" font-family="JetBrains Mono, monospace" font-size="18">STYLE: ${escapeXml(request.style || 'cinematic-studio')} · ${width}×${height} · #${hash.slice(0, 6)}</text>
  ${lines
    .map(
      (line, idx) =>
        `<text x="${Math.round(width * 0.1)}" y="${titleYStart + idx * lineStep}" fill="#fafafa" font-family="Inter, PingFang SC, Microsoft YaHei, sans-serif" font-size="${fontSize}" font-weight="700">${escapeXml(line)}</text>`,
    )
    .join('\n  ')}
  <circle cx="${Math.round(width * 0.82)}" cy="${Math.round(height * 0.28)}" r="${Math.round(Math.min(width, height) * 0.08)}" fill="none" stroke="hsla(${hueC}, 82%, 66%, 0.45)" stroke-width="3" />
  <circle cx="${Math.round(width * 0.82)}" cy="${Math.round(height * 0.28)}" r="${Math.round(Math.min(width, height) * 0.045)}" fill="hsla(${hueA}, 82%, 62%, 0.35)" />
</svg>`;

  return {
    buffer: Buffer.from(svg, 'utf8'),
    extension: 'svg',
    adapterUsed: 'local-fallback',
    modelUsed: 'coodance-procedural-svg',
    revisedPrompt: request.prompt,
    isFallback: true,
    note: '未配置 AI 生图密钥或选择离线模式，已生成程序化主题视觉插画（配置 OpenAI / 火山方舟密钥后自动切换真实 AI 生图）。',
  };
}

async function callOpenAiCompatibleImageApi(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  prompt: string;
  size?: string;
  adapterId: Exclude<ImageProviderAdapterId, 'local-fallback'>;
  abortSignal?: AbortSignal;
}): Promise<ImageGenOutput> {
  const endpoint = `${params.baseUrl.replace(/\/+$/, '')}/images/generations`;
  const payload: Record<string, unknown> = {
    model: params.model,
    prompt: params.prompt,
    size: params.size || '1792x1024',
    n: 1,
  };
  // OpenAI gpt-image-* models always return b64_json and reject the legacy response_format param
  if (!/^gpt-image-/i.test(params.model)) {
    payload.response_format = 'b64_json';
  }

  const signal = params.abortSignal
    ? AbortSignal.any([params.abortSignal, AbortSignal.timeout(90_000)])
    : AbortSignal.timeout(90_000);

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.apiKey}`,
    },
    body: JSON.stringify(payload),
    signal,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Image API (${params.adapterId}) HTTP ${res.status}: ${errText.slice(0, 320)}`);
  }

  const json = (await res.json()) as {
    data?: Array<{ b64_json?: string; url?: string; revised_prompt?: string }>;
  };
  const first = json.data?.[0];
  if (!first) {
    throw new Error(`Image API (${params.adapterId}) returned empty data array.`);
  }

  if (first.b64_json) {
    const buf = Buffer.from(first.b64_json, 'base64');
    return {
      buffer: buf,
      extension: 'png',
      adapterUsed: params.adapterId,
      modelUsed: params.model,
      revisedPrompt: first.revised_prompt || params.prompt,
      isFallback: false,
      note: `已通过 ${params.adapterId} (${params.model}) 生成图片素材`,
    };
  }

  if (first.url) {
    const dlSignal = params.abortSignal
      ? AbortSignal.any([params.abortSignal, AbortSignal.timeout(60_000)])
      : AbortSignal.timeout(60_000);
    const imgRes = await fetch(first.url, { signal: dlSignal });
    if (!imgRes.ok) {
      throw new Error(`Failed to download generated image from ${first.url} (HTTP ${imgRes.status})`);
    }
    const contentType = (imgRes.headers.get('content-type') || '').toLowerCase();
    const ext: 'png' | 'jpg' | 'webp' = contentType.includes('jpeg') || contentType.includes('jpg')
      ? 'jpg'
      : contentType.includes('webp')
        ? 'webp'
        : 'png';
    const buf = Buffer.from(await imgRes.arrayBuffer());
    return {
      buffer: buf,
      extension: ext,
      adapterUsed: params.adapterId,
      modelUsed: params.model,
      revisedPrompt: first.revised_prompt || params.prompt,
      isFallback: false,
      note: `已通过 ${params.adapterId} (${params.model}) 生成并下载图片素材`,
    };
  }

  throw new Error(`Image API (${params.adapterId}) returned neither b64_json nor url.`);
}

export async function generateAiImage(
  settings: AppSettings,
  request: ImageGenRequest,
  onLog?: (msg: string, level?: 'info' | 'warn') => void,
  abortSignal?: AbortSignal,
): Promise<ImageGenOutput> {
  if (abortSignal?.aborted) {
    throw new Error('Pipeline run cancelled');
  }
  const adapter = request.adapter || settings.aiMedia.image.defaultAdapter || 'openai-compatible';
  const fullPrompt = [request.prompt, request.style ? `Style: ${request.style}` : '']
    .filter(Boolean)
    .join('. ');

  if (adapter === 'local-fallback') {
    return generateLocalSvgArtwork({ ...request, prompt: fullPrompt });
  }

  if (adapter === 'volc-ark') {
    const cfg = settings.aiMedia.image.volcArk;
    if (!cfg.apiKey.trim()) {
      onLog?.('未配置火山方舟 Seedream API Key，自动降级为离线程序化视觉插画。', 'warn');
      return generateLocalSvgArtwork({ ...request, prompt: fullPrompt });
    }
    return callOpenAiCompatibleImageApi({
      baseUrl: cfg.baseUrl || 'https://ark.cn-beijing.volces.com/api/v3',
      apiKey: cfg.apiKey.trim(),
      model: request.model?.trim() || cfg.model || 'doubao-seedream-3-0-t2i-250415',
      prompt: fullPrompt,
      size: request.size || '1280x720',
      adapterId: 'volc-ark',
      abortSignal,
    });
  }

  // openai-compatible
  const cfg = settings.aiMedia.image.openai;
  const apiKey = (cfg.apiKey || settings.ai.apiKey || '').trim();
  if (!apiKey) {
    onLog?.('未配置 OpenAI 兼容生图 API Key，自动降级为离线程序化视觉插画。', 'warn');
    return generateLocalSvgArtwork({ ...request, prompt: fullPrompt });
  }

  return callOpenAiCompatibleImageApi({
    baseUrl: cfg.baseUrl || settings.ai.baseUrl || 'https://api.openai.com/v1',
    apiKey,
    model: request.model?.trim() || cfg.model || 'gpt-image-1',
    prompt: fullPrompt,
    size: request.size || '1792x1024',
    adapterId: 'openai-compatible',
    abortSignal,
  });
}
