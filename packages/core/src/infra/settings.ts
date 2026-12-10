import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AppSettings,
  ImageProviderAdapterId,
  LlmProfileConfig,
  VideoProviderAdapterId,
} from '../types/index.js';
import { getConfigDir, getDefaultWorkspaceDir } from './paths.js';

const ENC_PREFIX = 'enc:v1:';

function deriveLocalKey(): Buffer {
  const seed = `${os.hostname()}|${os.userInfo().username}|coodance-studio-key-v1`;
  return crypto.createHash('sha256').update(seed).digest();
}

export function encryptSecret(plain: string): string {
  if (!plain || plain.startsWith(ENC_PREFIX)) return plain;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveLocalKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptSecret(stored: string): string {
  if (!stored || !stored.startsWith(ENC_PREFIX)) return stored || '';
  try {
    const rest = stored.slice(ENC_PREFIX.length);
    const [ivB64, tagB64, dataB64] = rest.split(':');
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      deriveLocalKey(),
      Buffer.from(ivB64, 'base64'),
    );
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(dataB64, 'base64')),
      decipher.final(),
    ]);
    return plain.toString('utf8');
  } catch {
    return '';
  }
}

export function getDefaultSettings(): AppSettings {
  const defaultOpenAiKey = process.env.OPENAI_API_KEY || '';
  const defaultOpenAiBase = process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1';
  const defaultOpenAiModel = process.env.OPENAI_MODEL || 'gpt-4o-mini';
  const volcArkKey = process.env.VOLC_ARK_API_KEY || process.env.ARK_API_KEY || '';
  const volcArkBase =
    process.env.VOLC_ARK_BASE_URL || 'https://ark.cn-beijing.volces.com/api/v3';

  return {
    workspaceDir: getDefaultWorkspaceDir(),
    language: 'zh-CN',
    uiTheme: 'dark',
    tts: {
      defaultProvider: 'doubao',
      defaultSpeed: 1.05,
      silenceThresholdDb: -38,
      maxInternalPauseMs: 240,
      paragraphPauseMs: 560,
      sentencePauseMs: 220,
      doubao: {
        appId: process.env.VOLC_TTS_APP_ID || '',
        accessToken: process.env.VOLC_TTS_ACCESS_TOKEN || '',
        resourceId: process.env.VOLC_TTS_RESOURCE_ID || 'seed-tts-2.0',
        voiceType: process.env.VOLC_TTS_VOICE || 'zh_female_vv_uranus_bigtts',
        endpoint:
          process.env.VOLC_TTS_ENDPOINT ||
          'https://openspeech.bytedance.com/api/v3/tts/unidirectional',
      },
      edge: {
        voice: 'zh-CN-XiaoxiaoNeural',
      },
    },
    ai: {
      enabled: Boolean(defaultOpenAiKey),
      baseUrl: defaultOpenAiBase,
      apiKey: defaultOpenAiKey,
      model: defaultOpenAiModel,
      defaultProfileId: 'default',
      profiles: [
        {
          id: 'default',
          name: 'Default OpenAI Compatible',
          baseUrl: defaultOpenAiBase,
          apiKey: defaultOpenAiKey,
          model: defaultOpenAiModel,
        },
      ],
    },
    aiMedia: {
      image: {
        defaultAdapter: (process.env.COODANCE_IMAGE_ADAPTER as ImageProviderAdapterId) || 'openai-compatible',
        openai: {
          baseUrl: process.env.OPENAI_IMAGE_BASE_URL || defaultOpenAiBase,
          apiKey: process.env.OPENAI_IMAGE_API_KEY || defaultOpenAiKey,
          model: process.env.OPENAI_IMAGE_MODEL || 'gpt-image-1',
        },
        volcArk: {
          baseUrl: volcArkBase,
          apiKey: volcArkKey,
          model: process.env.VOLC_ARK_IMAGE_MODEL || 'doubao-seedream-3-0-t2i-250415',
        },
      },
      video: {
        defaultAdapter: (process.env.COODANCE_VIDEO_ADAPTER as VideoProviderAdapterId) || 'volc-ark',
        volcArk: {
          baseUrl: volcArkBase,
          apiKey: volcArkKey,
          model: process.env.VOLC_ARK_VIDEO_MODEL || 'doubao-seedance-1-0-lite-t2v-250428',
        },
        genericRest: {
          submitUrl: process.env.VIDEO_GEN_SUBMIT_URL || '',
          statusUrlTemplate: process.env.VIDEO_GEN_STATUS_URL || '',
          apiKey: process.env.VIDEO_GEN_API_KEY || '',
          model: process.env.VIDEO_GEN_MODEL || '',
          taskIdPath: 'id',
          statusPath: 'status',
          videoUrlPath: 'content.video_url',
          doneStatusValue: 'succeeded',
          failedStatusValue: 'failed',
        },
      },
    },
    ffmpeg: {
      ffmpegPath: process.env.FFMPEG_PATH || '',
      ffprobePath: process.env.FFPROBE_PATH || '',
    },
    security: {
      webAccessToken: process.env.COODANCE_ACCESS_TOKEN || '',
    },
    mcp: {
      enabled: process.env.COODANCE_MCP_ENABLED !== '0',
      fixedPortEnabled: process.env.COODANCE_MCP_FIXED_PORT_DISABLED !== '1',
      fixedPort: process.env.COODANCE_PORT ? Number(process.env.COODANCE_PORT) || 4170 : 4170,
      autoSnapshotOnAgentWrite: true,
      allowPaidTtsFromAgent: false,
      allowPaidAiMediaFromAgent: false,
    },
    pipeline: {
      maxConcurrentPipelines: 4,
      maxConcurrentRenders: 2,
      defaultTheme: 'obsidian-studio',
    },
    update: {
      autoCheck: process.env.COODANCE_AUTO_UPDATE_DISABLED !== '1',
      autoDownload: false,
      includePrerelease: false,
      mirrorMode: 'auto',
      customMirrorPrefix: process.env.COODANCE_UPDATE_MIRROR || '',
      skippedVersion: '',
      lastCheckedAt: undefined,
    },
  };
}

function getSettingsPath(): string {
  const dir = getConfigDir();
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, 'settings.json');
}

function normalizeMirrorMode(
  mode: unknown,
  fallback: AppSettings['update']['mirrorMode'],
): AppSettings['update']['mirrorMode'] {
  if (mode === 'auto' || mode === 'cn-only' || mode === 'custom' || mode === 'direct') {
    return mode;
  }
  return fallback;
}

function normalizeImageAdapter(
  adapter: unknown,
  fallback: ImageProviderAdapterId,
): ImageProviderAdapterId {
  if (adapter === 'openai-compatible' || adapter === 'volc-ark' || adapter === 'local-fallback') {
    return adapter;
  }
  return fallback;
}

function normalizeVideoAdapter(
  adapter: unknown,
  fallback: VideoProviderAdapterId,
): VideoProviderAdapterId {
  if (adapter === 'volc-ark' || adapter === 'generic-async-rest' || adapter === 'local-fallback') {
    return adapter;
  }
  return fallback;
}

function resolveDecryptedProfiles(
  rawProfiles: LlmProfileConfig[] | undefined,
  fallbackAi: { baseUrl: string; apiKey: string; model: string },
): LlmProfileConfig[] {
  if (!Array.isArray(rawProfiles) || rawProfiles.length === 0) {
    return [
      {
        id: 'default',
        name: 'Default OpenAI Compatible',
        baseUrl: fallbackAi.baseUrl,
        apiKey: fallbackAi.apiKey,
        model: fallbackAi.model,
      },
    ];
  }
  return rawProfiles.map((p, idx) => ({
    id: (p.id || `profile-${idx + 1}`).trim(),
    name: (p.name || p.id || `Profile ${idx + 1}`).trim(),
    baseUrl: (p.baseUrl || fallbackAi.baseUrl).trim(),
    apiKey: decryptSecret(p.apiKey || ''),
    model: (p.model || fallbackAi.model).trim(),
  }));
}

export function loadSettings(): AppSettings {
  const defaults = getDefaultSettings();
  const filePath = getSettingsPath();
  if (!fs.existsSync(filePath)) {
    return defaults;
  }

  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<AppSettings>;
    const aiApiKey = decryptSecret(raw.ai?.apiKey || '') || defaults.ai.apiKey;
    const aiBaseUrl = raw.ai?.baseUrl || defaults.ai.baseUrl;
    const aiModel = raw.ai?.model || defaults.ai.model;

    const merged: AppSettings = {
      workspaceDir: process.env.COODANCE_WORKSPACE || raw.workspaceDir || defaults.workspaceDir,
      language: raw.language === 'en-US' ? 'en-US' : 'zh-CN',
      uiTheme: raw.uiTheme === 'light' ? 'light' : 'dark',
      tts: {
        ...defaults.tts,
        ...(raw.tts || {}),
        doubao: {
          ...defaults.tts.doubao,
          ...(raw.tts?.doubao || {}),
          accessToken:
            decryptSecret(raw.tts?.doubao?.accessToken || '') || defaults.tts.doubao.accessToken,
        },
        edge: {
          ...defaults.tts.edge,
          ...(raw.tts?.edge || {}),
        },
      },
      ai: {
        ...defaults.ai,
        ...(raw.ai || {}),
        baseUrl: aiBaseUrl,
        apiKey: aiApiKey,
        model: aiModel,
        defaultProfileId: raw.ai?.defaultProfileId || 'default',
        profiles: resolveDecryptedProfiles(raw.ai?.profiles, {
          baseUrl: aiBaseUrl,
          apiKey: aiApiKey,
          model: aiModel,
        }),
      },
      aiMedia: {
        image: {
          defaultAdapter: normalizeImageAdapter(
            raw.aiMedia?.image?.defaultAdapter,
            defaults.aiMedia.image.defaultAdapter,
          ),
          openai: {
            ...defaults.aiMedia.image.openai,
            ...(raw.aiMedia?.image?.openai || {}),
            apiKey:
              decryptSecret(raw.aiMedia?.image?.openai?.apiKey || '') ||
              defaults.aiMedia.image.openai.apiKey,
          },
          volcArk: {
            ...defaults.aiMedia.image.volcArk,
            ...(raw.aiMedia?.image?.volcArk || {}),
            apiKey:
              decryptSecret(raw.aiMedia?.image?.volcArk?.apiKey || '') ||
              defaults.aiMedia.image.volcArk.apiKey,
          },
        },
        video: {
          defaultAdapter: normalizeVideoAdapter(
            raw.aiMedia?.video?.defaultAdapter,
            defaults.aiMedia.video.defaultAdapter,
          ),
          volcArk: {
            ...defaults.aiMedia.video.volcArk,
            ...(raw.aiMedia?.video?.volcArk || {}),
            apiKey:
              decryptSecret(raw.aiMedia?.video?.volcArk?.apiKey || '') ||
              defaults.aiMedia.video.volcArk.apiKey,
          },
          genericRest: {
            ...defaults.aiMedia.video.genericRest,
            ...(raw.aiMedia?.video?.genericRest || {}),
            apiKey:
              decryptSecret(raw.aiMedia?.video?.genericRest?.apiKey || '') ||
              defaults.aiMedia.video.genericRest.apiKey,
          },
        },
      },
      ffmpeg: {
        ...defaults.ffmpeg,
        ...(raw.ffmpeg || {}),
      },
      security: {
        webAccessToken:
          process.env.COODANCE_ACCESS_TOKEN ||
          decryptSecret(raw.security?.webAccessToken || '') ||
          defaults.security.webAccessToken,
      },
      mcp: {
        ...defaults.mcp,
        ...(raw.mcp || {}),
        fixedPort:
          typeof raw.mcp?.fixedPort === 'number' &&
          raw.mcp.fixedPort >= 1024 &&
          raw.mcp.fixedPort <= 65535
            ? Math.round(raw.mcp.fixedPort)
            : defaults.mcp.fixedPort,
        allowPaidAiMediaFromAgent:
          typeof raw.mcp?.allowPaidAiMediaFromAgent === 'boolean'
            ? raw.mcp.allowPaidAiMediaFromAgent
            : defaults.mcp.allowPaidAiMediaFromAgent,
      },
      pipeline: {
        ...defaults.pipeline,
        ...(raw.pipeline || {}),
        maxConcurrentPipelines: Math.max(
          1,
          Math.min(16, Number(raw.pipeline?.maxConcurrentPipelines) || defaults.pipeline.maxConcurrentPipelines),
        ),
        maxConcurrentRenders: Math.max(
          1,
          Math.min(4, Number(raw.pipeline?.maxConcurrentRenders) || defaults.pipeline.maxConcurrentRenders),
        ),
      },
      update: {
        ...defaults.update,
        ...(raw.update || {}),
        autoCheck:
          typeof raw.update?.autoCheck === 'boolean'
            ? raw.update.autoCheck
            : defaults.update.autoCheck,
        autoDownload:
          typeof raw.update?.autoDownload === 'boolean'
            ? raw.update.autoDownload
            : defaults.update.autoDownload,
        includePrerelease:
          typeof raw.update?.includePrerelease === 'boolean'
            ? raw.update.includePrerelease
            : defaults.update.includePrerelease,
        mirrorMode: normalizeMirrorMode(raw.update?.mirrorMode, defaults.update.mirrorMode),
        customMirrorPrefix:
          typeof raw.update?.customMirrorPrefix === 'string'
            ? raw.update.customMirrorPrefix.trim()
            : defaults.update.customMirrorPrefix,
        skippedVersion:
          typeof raw.update?.skippedVersion === 'string'
            ? raw.update.skippedVersion.trim()
            : defaults.update.skippedVersion,
        lastCheckedAt:
          typeof raw.update?.lastCheckedAt === 'string' ? raw.update.lastCheckedAt : undefined,
      },
    };
    return merged;
  } catch {
    return defaults;
  }
}

function unmaskOrKeep(incoming: string | undefined, current: string): string {
  if (incoming === undefined) return current;
  if (incoming === '••••••••') return current;
  return incoming;
}

export function saveSettings(partial: Partial<AppSettings>): AppSettings {
  const current = loadSettings();
  const nextFixedPort =
    typeof partial.mcp?.fixedPort === 'number' &&
    partial.mcp.fixedPort >= 1024 &&
    partial.mcp.fixedPort <= 65535
      ? Math.round(partial.mcp.fixedPort)
      : current.mcp.fixedPort;

  const currentProfilesById = new Map((current.ai.profiles || []).map((p) => [p.id, p]));
  const incomingProfiles = partial.ai?.profiles;
  const nextAiBaseUrl = partial.ai?.baseUrl ?? current.ai.baseUrl;
  const nextAiApiKey = unmaskOrKeep(partial.ai?.apiKey, current.ai.apiKey);
  const nextAiModel = partial.ai?.model ?? current.ai.model;

  const nextProfiles: LlmProfileConfig[] = incomingProfiles
    ? incomingProfiles.map((p, idx) => {
        const id = (p.id || `profile-${idx + 1}`).trim();
        const prev = currentProfilesById.get(id);
        let resolvedBaseUrl = (p.baseUrl || nextAiBaseUrl).trim();
        let resolvedModel = (p.model || nextAiModel).trim();
        let resolvedApiKey = unmaskOrKeep(p.apiKey, prev?.apiKey || '');

        // Keep 'default' profile in sync when callers (such as SettingsModal) edit top-level ai.* fields
        // while forwarding an untouched profiles array.
        if (id === 'default') {
          if (
            nextAiBaseUrl !== current.ai.baseUrl &&
            resolvedBaseUrl === (prev?.baseUrl || current.ai.baseUrl)
          ) {
            resolvedBaseUrl = nextAiBaseUrl;
          }
          if (
            nextAiModel !== current.ai.model &&
            resolvedModel === (prev?.model || current.ai.model)
          ) {
            resolvedModel = nextAiModel;
          }
          if (
            nextAiApiKey !== current.ai.apiKey &&
            resolvedApiKey === (prev?.apiKey || current.ai.apiKey)
          ) {
            resolvedApiKey = nextAiApiKey;
          }
        }

        return {
          id,
          name: (p.name || p.id || `Profile ${idx + 1}`).trim(),
          baseUrl: resolvedBaseUrl,
          apiKey: resolvedApiKey,
          model: resolvedModel,
        };
      })
    : (current.ai.profiles || []).map((p) =>
        p.id === 'default'
          ? { ...p, baseUrl: nextAiBaseUrl, apiKey: nextAiApiKey, model: nextAiModel }
          : p,
      );

  const next: AppSettings = {
    workspaceDir: partial.workspaceDir?.trim() || current.workspaceDir,
    language: partial.language || current.language,
    uiTheme: partial.uiTheme || current.uiTheme,
    tts: {
      ...current.tts,
      ...(partial.tts || {}),
      doubao: {
        ...current.tts.doubao,
        ...(partial.tts?.doubao || {}),
        accessToken: unmaskOrKeep(
          partial.tts?.doubao?.accessToken,
          current.tts.doubao.accessToken,
        ),
      },
      edge: {
        ...current.tts.edge,
        ...(partial.tts?.edge || {}),
      },
    },
    ai: {
      ...current.ai,
      ...(partial.ai || {}),
      baseUrl: nextAiBaseUrl,
      apiKey: nextAiApiKey,
      model: nextAiModel,
      profiles: nextProfiles,
    },
    aiMedia: {
      image: {
        defaultAdapter: normalizeImageAdapter(
          partial.aiMedia?.image?.defaultAdapter,
          current.aiMedia.image.defaultAdapter,
        ),
        openai: {
          ...current.aiMedia.image.openai,
          ...(partial.aiMedia?.image?.openai || {}),
          apiKey: unmaskOrKeep(
            partial.aiMedia?.image?.openai?.apiKey,
            current.aiMedia.image.openai.apiKey,
          ),
        },
        volcArk: {
          ...current.aiMedia.image.volcArk,
          ...(partial.aiMedia?.image?.volcArk || {}),
          apiKey: unmaskOrKeep(
            partial.aiMedia?.image?.volcArk?.apiKey,
            current.aiMedia.image.volcArk.apiKey,
          ),
        },
      },
      video: {
        defaultAdapter: normalizeVideoAdapter(
          partial.aiMedia?.video?.defaultAdapter,
          current.aiMedia.video.defaultAdapter,
        ),
        volcArk: {
          ...current.aiMedia.video.volcArk,
          ...(partial.aiMedia?.video?.volcArk || {}),
          apiKey: unmaskOrKeep(
            partial.aiMedia?.video?.volcArk?.apiKey,
            current.aiMedia.video.volcArk.apiKey,
          ),
        },
        genericRest: {
          ...current.aiMedia.video.genericRest,
          ...(partial.aiMedia?.video?.genericRest || {}),
          apiKey: unmaskOrKeep(
            partial.aiMedia?.video?.genericRest?.apiKey,
            current.aiMedia.video.genericRest.apiKey,
          ),
        },
      },
    },
    ffmpeg: {
      ...current.ffmpeg,
      ...(partial.ffmpeg || {}),
    },
    security: {
      webAccessToken: unmaskOrKeep(
        partial.security?.webAccessToken,
        current.security.webAccessToken,
      ),
    },
    mcp: {
      ...current.mcp,
      ...(partial.mcp || {}),
      fixedPort: nextFixedPort,
    },
    pipeline: {
      ...current.pipeline,
      ...(partial.pipeline || {}),
      maxConcurrentPipelines: Math.max(
        1,
        Math.min(
          16,
          Number(partial.pipeline?.maxConcurrentPipelines) ||
            current.pipeline.maxConcurrentPipelines,
        ),
      ),
      maxConcurrentRenders: Math.max(
        1,
        Math.min(
          4,
          Number(partial.pipeline?.maxConcurrentRenders) || current.pipeline.maxConcurrentRenders,
        ),
      ),
    },
    update: {
      ...current.update,
      ...(partial.update || {}),
      mirrorMode: normalizeMirrorMode(partial.update?.mirrorMode, current.update.mirrorMode),
      customMirrorPrefix:
        partial.update?.customMirrorPrefix !== undefined
          ? partial.update.customMirrorPrefix.trim()
          : current.update.customMirrorPrefix,
      skippedVersion:
        partial.update?.skippedVersion !== undefined
          ? partial.update.skippedVersion.trim()
          : current.update.skippedVersion,
    },
  };

  const toStore: AppSettings = {
    ...next,
    tts: {
      ...next.tts,
      doubao: {
        ...next.tts.doubao,
        accessToken: encryptSecret(next.tts.doubao.accessToken),
      },
    },
    ai: {
      ...next.ai,
      apiKey: encryptSecret(next.ai.apiKey),
      profiles: (next.ai.profiles || []).map((p) => ({
        ...p,
        apiKey: encryptSecret(p.apiKey),
      })),
    },
    aiMedia: {
      image: {
        ...next.aiMedia.image,
        openai: {
          ...next.aiMedia.image.openai,
          apiKey: encryptSecret(next.aiMedia.image.openai.apiKey),
        },
        volcArk: {
          ...next.aiMedia.image.volcArk,
          apiKey: encryptSecret(next.aiMedia.image.volcArk.apiKey),
        },
      },
      video: {
        ...next.aiMedia.video,
        volcArk: {
          ...next.aiMedia.video.volcArk,
          apiKey: encryptSecret(next.aiMedia.video.volcArk.apiKey),
        },
        genericRest: {
          ...next.aiMedia.video.genericRest,
          apiKey: encryptSecret(next.aiMedia.video.genericRest.apiKey),
        },
      },
    },
    security: {
      webAccessToken: encryptSecret(next.security.webAccessToken),
    },
  };

  fs.writeFileSync(getSettingsPath(), JSON.stringify(toStore, null, 2), 'utf8');
  return next;
}

export function resolveLlmProfile(
  settings: AppSettings,
  profileId?: string,
): { id: string; name: string; baseUrl: string; apiKey: string; model: string } {
  const targetId = profileId || settings.ai.defaultProfileId || 'default';
  const match = (settings.ai.profiles || []).find((p) => p.id === targetId);
  if (match) {
    return {
      id: match.id,
      name: match.name,
      baseUrl: match.baseUrl || settings.ai.baseUrl,
      apiKey: match.apiKey || settings.ai.apiKey,
      model: match.model || settings.ai.model,
    };
  }
  return {
    id: 'default',
    name: 'Default OpenAI Compatible',
    baseUrl: settings.ai.baseUrl,
    apiKey: settings.ai.apiKey,
    model: settings.ai.model,
  };
}

export function maskSettingsForClient(settings: AppSettings): AppSettings & {
  secretsStatus: {
    hasDoubaoToken: boolean;
    hasAiKey: boolean;
    hasOpenAiImageKey: boolean;
    hasVolcArkImageKey: boolean;
    hasVolcArkVideoKey: boolean;
    hasGenericVideoKey: boolean;
    hasWebAccessToken: boolean;
  };
} {
  return {
    ...settings,
    tts: {
      ...settings.tts,
      doubao: {
        ...settings.tts.doubao,
        accessToken: settings.tts.doubao.accessToken ? '••••••••' : '',
      },
    },
    ai: {
      ...settings.ai,
      apiKey: settings.ai.apiKey ? '••••••••' : '',
      profiles: (settings.ai.profiles || []).map((p) => ({
        ...p,
        apiKey: p.apiKey ? '••••••••' : '',
      })),
    },
    aiMedia: {
      image: {
        ...settings.aiMedia.image,
        openai: {
          ...settings.aiMedia.image.openai,
          apiKey: settings.aiMedia.image.openai.apiKey ? '••••••••' : '',
        },
        volcArk: {
          ...settings.aiMedia.image.volcArk,
          apiKey: settings.aiMedia.image.volcArk.apiKey ? '••••••••' : '',
        },
      },
      video: {
        ...settings.aiMedia.video,
        volcArk: {
          ...settings.aiMedia.video.volcArk,
          apiKey: settings.aiMedia.video.volcArk.apiKey ? '••••••••' : '',
        },
        genericRest: {
          ...settings.aiMedia.video.genericRest,
          apiKey: settings.aiMedia.video.genericRest.apiKey ? '••••••••' : '',
        },
      },
    },
    security: {
      webAccessToken: settings.security.webAccessToken ? '••••••••' : '',
    },
    secretsStatus: {
      hasDoubaoToken: Boolean(settings.tts.doubao.accessToken),
      hasAiKey: Boolean(settings.ai.apiKey),
      hasOpenAiImageKey: Boolean(settings.aiMedia.image.openai.apiKey),
      hasVolcArkImageKey: Boolean(settings.aiMedia.image.volcArk.apiKey),
      hasVolcArkVideoKey: Boolean(settings.aiMedia.video.volcArk.apiKey),
      hasGenericVideoKey: Boolean(settings.aiMedia.video.genericRest.apiKey),
      hasWebAccessToken: Boolean(settings.security.webAccessToken),
    },
  };
}
