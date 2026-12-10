import fs from 'node:fs';
import path from 'node:path';
import { parseScriptText } from './scriptParser.js';
import { NodeModuleDefinition } from '../contract.js';

function toFiniteNonNegOr(val: unknown, fallback: number): number {
  if (val === undefined || val === null || typeof val === 'boolean') return fallback;
  if (typeof val === 'string' && val.trim() === '') return fallback;
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export const scriptEditorNodeModule: NodeModuleDefinition = {
  meta: {
    type: 'script.editor',
    category: 'script',
    title: '文案编辑与解析',
    titleEn: 'Script Editor & Parser',
    description:
      '管理当前流水线的 script.txt 口播文案，按行解析分镜视觉备注（# / //）与 [pause:ms] 停顿标记，支持展开可视化口播编辑器精修。',
    descriptionEn:
      'Reads, edits, and parses pipeline workspace/script.txt into structured sentences with visual notes and pause markers.',
    icon: 'FileText',
    accentColor: '#f59e0b',
    workbench: 'script',
    inputs: [{ key: 'script', label: '上游文案（可选）', labelEn: 'Incoming Script', type: 'script' }],
    outputs: [
      { key: 'script', label: '定稿口播文案', labelEn: 'Script Text', type: 'script' },
      { key: 'sentences', label: '结构化句子列表', labelEn: 'Parsed Sentences', type: 'array' },
      { key: 'sentenceCount', label: '句子数', labelEn: 'Sentence Count', type: 'number' },
    ],
    configFields: [
      {
        key: 'preferWorkspaceFile',
        label: '优先读取磁盘已编辑的 script.txt（保留人工精修稿）',
        labelEn: 'Prefer Workspace script.txt',
        type: 'boolean',
        defaultValue: true,
      },
      {
        key: 'sentencePauseMs',
        label: '句间默认停顿 (ms)',
        labelEn: 'Sentence Pause (ms)',
        type: 'number',
        defaultValue: 220,
        min: 0,
        max: 2000,
        step: 20,
      },
      {
        key: 'paragraphPauseMs',
        label: '段落默认停顿 (ms)',
        labelEn: 'Paragraph Pause (ms)',
        type: 'number',
        defaultValue: 560,
        min: 0,
        max: 3000,
        step: 40,
      },
    ],
    defaultConfig: {
      preferWorkspaceFile: true,
      sentencePauseMs: 220,
      paragraphPauseMs: 560,
    },
  },
  async execute(ctx) {
    const cfg = ctx.node.config || {};
    const preferWorkspaceFile = cfg.preferWorkspaceFile !== false;
    const incomingScript =
      typeof ctx.inputs.script === 'string' && ctx.inputs.script.trim()
        ? ctx.inputs.script.trim()
        : '';

    fs.mkdirSync(path.dirname(ctx.pipelinePaths.scriptFile), { recursive: true });
    const hasWorkspaceFile =
      fs.existsSync(ctx.pipelinePaths.scriptFile) &&
      fs.readFileSync(ctx.pipelinePaths.scriptFile, 'utf8').trim().length > 0;

    let finalScript = '';
    if (incomingScript && (!preferWorkspaceFile || !hasWorkspaceFile)) {
      finalScript = incomingScript;
      fs.writeFileSync(ctx.pipelinePaths.scriptFile, `${finalScript}\n`, 'utf8');
    } else if (hasWorkspaceFile) {
      finalScript = fs.readFileSync(ctx.pipelinePaths.scriptFile, 'utf8');
    } else if (typeof cfg.fallbackScript === 'string' && cfg.fallbackScript.trim()) {
      finalScript = cfg.fallbackScript.trim();
      fs.writeFileSync(ctx.pipelinePaths.scriptFile, `${finalScript}\n`, 'utf8');
    }

    if (!finalScript.trim()) {
      throw new Error('口播文案为空：请先在上游连接 AI 文案生成节点，或点击「展开工作台」编写 script.txt。');
    }

    const defaultSentencePause = toFiniteNonNegOr(ctx.settings.tts.sentencePauseMs, 220);
    const defaultParagraphPause = toFiniteNonNegOr(ctx.settings.tts.paragraphPauseMs, 560);
    const sentences = parseScriptText(finalScript, {
      sentencePauseMs: toFiniteNonNegOr(cfg.sentencePauseMs, defaultSentencePause),
      paragraphPauseMs: toFiniteNonNegOr(cfg.paragraphPauseMs, defaultParagraphPause),
    });

    if (sentences.length === 0) {
      throw new Error('script.txt 中未解析到有效口播句子（所有非空行均为 # / // 注释）。');
    }

    ctx.emitProgress(1, `文案解析就绪：共 ${sentences.length} 句口播`, 'script', 'success');

    return {
      outputs: {
        script: finalScript,
        sentences,
        sentenceCount: sentences.length,
        scriptFile: ctx.pipelinePaths.scriptFile,
      },
      summary: `${sentences.length} 句口播就绪`,
    };
  },
};
