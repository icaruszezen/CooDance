import { ImageProviderAdapterId, VideoProviderAdapterId } from '../types/index.js';

export interface LlmChatRequest {
  systemPrompt: string;
  userPrompt: string;
  temperature?: number;
  jsonMode?: boolean;
  profileId?: string;
  baseUrlOverride?: string;
  apiKeyOverride?: string;
  modelOverride?: string;
  timeoutMs?: number;
  abortSignal?: AbortSignal;
}

export interface LlmChatResult {
  content: string;
  model: string;
  provider: 'llm' | 'fallback';
}

export interface ImageGenRequest {
  prompt: string;
  negativePrompt?: string;
  size?: string; // e.g. '1920x1080', '1792x1024', '1024x1024', '1080x1920'
  style?: string;
  adapter?: ImageProviderAdapterId;
  model?: string;
  filenamePrefix?: string;
  seed?: number;
}

export interface ImageGenOutput {
  buffer: Buffer;
  extension: 'png' | 'jpg' | 'webp' | 'svg';
  adapterUsed: ImageProviderAdapterId;
  modelUsed: string;
  revisedPrompt?: string;
  isFallback: boolean;
  note: string;
}

export interface VideoGenRequest {
  prompt: string;
  referenceImagePath?: string;
  durationSec?: number;
  aspectRatio?: '16:9' | '9:16' | '1:1';
  fps?: number;
  adapter?: VideoProviderAdapterId;
  model?: string;
  filenamePrefix?: string;
}

export interface VideoGenOutput {
  filePath: string;
  adapterUsed: VideoProviderAdapterId;
  modelUsed: string;
  durationSec: number;
  isFallback: boolean;
  note: string;
}
