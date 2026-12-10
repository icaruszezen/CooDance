import { AppSettings } from '../../types/index.js';
import { resolveLlmProfile } from '../../infra/settings.js';
import { LlmChatRequest, LlmChatResult } from '../types.js';

export async function invokeLlmChat(
  settings: AppSettings,
  request: LlmChatRequest,
): Promise<LlmChatResult | null> {
  const profile = resolveLlmProfile(settings, request.profileId);
  const apiKey = (request.apiKeyOverride ?? profile.apiKey ?? '').trim();
  if (!apiKey) {
    return null;
  }

  const baseUrl = (request.baseUrlOverride || profile.baseUrl || 'https://api.openai.com/v1').replace(
    /\/+$/,
    '',
  );
  const model = (request.modelOverride || profile.model || 'gpt-4o-mini').trim();

  const body: Record<string, unknown> = {
    model,
    temperature: request.temperature ?? 0.5,
    messages: [
      { role: 'system', content: request.systemPrompt },
      { role: 'user', content: request.userPrompt },
    ],
  };

  if (request.jsonMode) {
    body.response_format = { type: 'json_object' };
  }

  const timeoutSignal = AbortSignal.timeout(request.timeoutMs ?? 60_000);
  const signal = request.abortSignal
    ? AbortSignal.any([request.abortSignal, timeoutSignal])
    : timeoutSignal;

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`LLM API HTTP ${res.status}: ${errText.slice(0, 320)}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = data.choices?.[0]?.message?.content?.trim();
  if (!content) {
    throw new Error('LLM API returned empty completion content.');
  }

  return {
    content,
    model,
    provider: 'llm',
  };
}
