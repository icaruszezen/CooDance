import fs from 'node:fs';
import path from 'node:path';
import { invokeLlmChat } from '../../providers/llm/openaiCompatible.js';
import { parseScriptText } from './scriptParser.js';
import { NodeModuleDefinition } from '../contract.js';

function buildDeterministicScript(params: {
  topic: string;
  style: string;
  targetDurationSec: number;
  audience: string;
  keyPoints: string;
}): string {
  const topic = params.topic.trim() || 'CooDance 模块化视频生产流水线';
  const points = params.keyPoints
    .split(/\r?\n|[,，;；]/)
    .map((s) => s.trim())
    .filter(Boolean);

  const p1 = points[0] || '将文案、配音、AI 素材与剪辑拆分为独立可复用节点';
  const p2 = points[1] || '支持多分支并行执行与逐句气口自动裁切';
  const p3 = points[2] || '保留 5 轨时间轴精剪工作台与一键 60 帧渲染导出';

  return `# 镜头 01 · 开场引出：${topic}
欢迎了解「${topic}」，今天我们面向${params.audience || '内容创作者与技术团队'}，用${params.style || '清晰紧凑的产品演示'}风格快速拆解核心价值。

# 镜头 02 · 核心亮点一：${p1}
首先看第一大突破：${p1}，让每一次创作都能像搭积木一样自由编排与复用。

# 镜头 03 · 核心亮点二：${p2}
其次在效率层面：${p2}，极大缩短从创意到成片的迭代周期。

# 镜头 04 · 核心亮点三：${p3}
更关键的是：${p3}，兼顾全自动批量生产与关键镜头的人工精细打磨。

# 镜头 05 · 总结行动：开启自动化视频创作
现在就可以套用模板，在同一工程下并行运行多条流水线，高效交付你的下一条成片。[pause:450]
`;
}

export const aiScriptGenNodeModule: NodeModuleDefinition = {
  meta: {
    type: 'script.ai-gen',
    category: 'script',
    title: 'AI 文案生成',
    titleEn: 'AI Script Generator',
    description:
      '根据视频主题、受众、风格与目标时长，调用 OpenAI 兼容大模型自动生成带 # 视觉备注和 [pause] 停顿标记的标准口播脚本（无密钥时自动启用结构化离线模板兜底）。',
    descriptionEn:
      'Generates structured voiceover scripts with # visual notes and [pause] tags using OpenAI-compatible LLMs, with deterministic offline fallback.',
    icon: 'Sparkles',
    accentColor: '#f59e0b',
    workbench: 'script',
    inputs: [
      { key: 'topic', label: '视频主题', labelEn: 'Topic', type: 'string', required: true },
      { key: 'reference', label: '参考资料/提纲', labelEn: 'Reference', type: 'string' },
    ],
    outputs: [
      { key: 'script', label: '口播文案全文', labelEn: 'Script Text', type: 'script' },
      { key: 'sentences', label: '结构化分句列表', labelEn: 'Sentences Array', type: 'array' },
      { key: 'sentenceCount', label: '句子数量', labelEn: 'Sentence Count', type: 'number' },
    ],
    configFields: [
      {
        key: 'topicOverride',
        label: '主题提示（支持 {{变量}}，留空则读入参）',
        labelEn: 'Topic Prompt',
        type: 'textarea',
        defaultValue: '',
        placeholder: '例如：{{start.topic}}',
        supportsVariables: true,
      },
      {
        key: 'style',
        label: '文案风格',
        labelEn: 'Script Style',
        type: 'select',
        defaultValue: 'tech-launch',
        options: [
          { value: 'tech-launch', label: '科技产品发布风（精炼有力）' },
          { value: 'tutorial', label: '深度实操教程风（步骤清晰）' },
          { value: 'storytelling', label: '短视频叙事风（强钩子节奏）' },
          { value: 'editorial', label: '杂志深度解读风（理性克制）' },
        ],
      },
      {
        key: 'audience',
        label: '目标受众',
        labelEn: 'Target Audience',
        type: 'text',
        defaultValue: '开发者、产品经理与视频创作者',
      },
      {
        key: 'targetDurationSec',
        label: '目标时长（秒）',
        labelEn: 'Target Duration (sec)',
        type: 'number',
        defaultValue: 45,
        min: 10,
        max: 600,
        step: 5,
      },
      {
        key: 'keyPoints',
        label: '核心卖点 / 大纲要点',
        labelEn: 'Key Points',
        type: 'textarea',
        defaultValue: '',
        placeholder: '每行一条核心要点，支持引用 {{start.variables}}...',
        supportsVariables: true,
      },
      {
        key: 'profileId',
        label: 'LLM 配置 Profile ID',
        labelEn: 'LLM Profile ID',
        type: 'text',
        defaultValue: 'default',
      },
      {
        key: 'model',
        label: '模型覆盖（留空使用全局配置）',
        labelEn: 'Model Override',
        type: 'text',
        defaultValue: '',
      },
      {
        key: 'writeToWorkspace',
        label: '写入当前流水线 script.txt',
        labelEn: 'Write to workspace/script.txt',
        type: 'boolean',
        defaultValue: true,
      },
    ],
    defaultConfig: {
      topicOverride: '',
      style: 'tech-launch',
      audience: '开发者、产品经理与视频创作者',
      targetDurationSec: 45,
      keyPoints: '',
      profileId: 'default',
      model: '',
      writeToWorkspace: true,
    },
  },
  async execute(ctx) {
    const cfg = ctx.node.config || {};
    const topicRaw =
      typeof cfg.topicOverride === 'string' && cfg.topicOverride.trim()
        ? ctx.interpolateText(cfg.topicOverride)
        : String(ctx.inputs.topic || ctx.triggerInputs.topic || 'CooDance 自动化视频演示');
    const reference =
      typeof ctx.inputs.reference === 'string' ? ctx.inputs.reference : '';
    const style = String(cfg.style || 'tech-launch');
    const audience = ctx.interpolateText(String(cfg.audience || '开发者与内容创作者'));
    const rawDur =
      cfg.targetDurationSec === undefined ||
      cfg.targetDurationSec === null ||
      typeof cfg.targetDurationSec === 'boolean' ||
      (typeof cfg.targetDurationSec === 'string' && cfg.targetDurationSec.trim() === '')
        ? 45
        : Number(cfg.targetDurationSec);
    const targetDurationSec = Math.max(10, Number.isFinite(rawDur) ? rawDur : 45);
    const keyPoints = ctx.interpolateText(String(cfg.keyPoints || ''));

    ctx.emitProgress(0.15, `正在为「${topicRaw.slice(0, 28)}」撰写口播文案...`, 'script', 'info');

    const systemPrompt = [
      'You are an expert short-form & tech-demo video scriptwriter for CooDance Studio.',
      'Write a crisp spoken script in Chinese using CooDance script.txt format:',
      '- Put visual/scene directions on comment lines starting with `# 镜头 XX · 简短视觉画面提示`.',
      '- Put each spoken sentence on its own plain text line (15-38 Chinese chars per line for natural TTS cadence).',
      '- Use blank lines between scenes for paragraph pauses, and optionally end the final sentence with `[pause:450]`.',
      '- Output ONLY the script text with no markdown code fences or extra explanations.',
    ].join('\n');

    const approxSentences = Math.max(4, Math.min(18, Math.round(targetDurationSec / 5)));
    const userPrompt = [
      `视频主题: ${topicRaw}`,
      `风格定位: ${style}`,
      `目标受众: ${audience}`,
      `目标时长: 约 ${targetDurationSec} 秒（约 ${approxSentences} 句口播）`,
      keyPoints ? `核心要点:\n${keyPoints}` : '',
      reference ? `参考素材/上文:\n${reference}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    let scriptText = '';
    let mode: 'llm' | 'fallback' = 'fallback';
    let modelUsed = 'deterministic-script-template';

    try {
      const llmRes = await invokeLlmChat(ctx.settings, {
        systemPrompt,
        userPrompt,
        temperature: 0.65,
        profileId: typeof cfg.profileId === 'string' ? cfg.profileId : 'default',
        modelOverride: typeof cfg.model === 'string' && cfg.model.trim() ? cfg.model.trim() : undefined,
        abortSignal: ctx.abortSignal,
      });

      if (llmRes?.content) {
        scriptText = llmRes.content.replace(/^```(?:text|markdown)?\s*/i, '').replace(/```\s*$/, '').trim();
        mode = 'llm';
        modelUsed = llmRes.model;
      }
    } catch (err) {
      if (ctx.abortSignal.aborted) {
        throw err;
      }
      ctx.emitProgress(
        0.55,
        `LLM 文案生成调用失败 (${err instanceof Error ? err.message : String(err)})，已降级为离线结构化脚本模板。`,
        'script',
        'warn',
      );
    }

    if (!scriptText) {
      scriptText = buildDeterministicScript({
        topic: topicRaw,
        style,
        targetDurationSec,
        audience,
        keyPoints,
      });
    }

    if (cfg.writeToWorkspace !== false) {
      fs.mkdirSync(path.dirname(ctx.pipelinePaths.scriptFile), { recursive: true });
      fs.writeFileSync(ctx.pipelinePaths.scriptFile, `${scriptText.trim()}\n`, 'utf8');
    }

    const sentences = parseScriptText(scriptText, {
      sentencePauseMs: ctx.settings.tts.sentencePauseMs,
      paragraphPauseMs: ctx.settings.tts.paragraphPauseMs,
    });

    ctx.emitProgress(
      1,
      `文案生成完成（${mode === 'llm' ? modelUsed : '离线模板'}）：共 ${sentences.length} 句口播`,
      'script',
      'success',
    );

    return {
      outputs: {
        script: scriptText,
        sentences,
        sentenceCount: sentences.length,
        mode,
        model: modelUsed,
      },
      summary: `${sentences.length} 句 · ${mode === 'llm' ? modelUsed : '离线模板'}`,
    };
  },
};
