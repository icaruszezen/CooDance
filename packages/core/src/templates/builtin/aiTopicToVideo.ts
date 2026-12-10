import { PipelineTemplate } from '../../types/index.js';

export const AI_TOPIC_TEMPLATE_ID = 'ai-topic-to-video';

export function buildAiTopicToVideoTemplate(): PipelineTemplate {
  const ts = '2026-01-01T00:00:00.000Z';
  return {
    id: AI_TOPIC_TEMPLATE_ID,
    name: 'AI 主题一键成片（含 Iterator 逐镜生图）',
    nameEn: 'AI Topic-to-Video (with Iterator Visual Gen)',
    description:
      '输入一个视频主题即可全自动创作：AI 写稿 → 并行执行「TTS 配音」与「Iterator 容器逐句 AI 生图」→ AI 分镜编排 → 强校验精剪 → Remotion 渲染输出（无密钥支持全链路离线兜底试跑）。',
    descriptionEn:
      'End-to-end AI video creation from a single topic: LLM script writer -> parallel TTS & Iterator per-sentence AI image generation -> Storyboard -> Render.',
    category: 'official',
    tags: ['AI 全自动', 'Iterator 子流', 'AI 生图', 'LLM 写稿'],
    icon: 'Sparkles',
    version: '2.0.0',
    createdAt: ts,
    updatedAt: ts,
    graph: {
      name: 'AI 主题一键成片',
      description: '从一句话主题自动生成文案、配音、配图与成片',
      version: '2.0.0',
      sourceTemplateId: AI_TOPIC_TEMPLATE_ID,
      viewport: { x: 24, y: 40, zoom: 0.72 },
      nodes: [
        {
          id: 'start',
          type: 'control.start',
          label: '开始 / 主题输入',
          position: { x: 40, y: 220 },
          config: {
            topic: 'AI 模块化视频流水线如何提升 10 倍剪辑效率',
            theme: 'cyber-emerald',
            aspectRatio: '16:9',
            variables: [],
          },
        },
        {
          id: 'ai_script',
          type: 'script.ai-gen',
          label: 'AI 口播文案生成',
          position: { x: 350, y: 220 },
          config: {
            topicOverride: '{{start.topic}}',
            style: 'tech-launch',
            audience: '开发者与内容创作者',
            targetDurationSec: 40,
            keyPoints: '模块化卡片编排\n多分支并行配音与生图\n可视化 5 轨精剪与一键导出',
            profileId: 'default',
            model: '',
            writeToWorkspace: true,
          },
          inputs: {
            topic: '{{start.topic}}',
          },
        },
        {
          id: 'voice_tts',
          type: 'voice.tts',
          label: 'TTS 语音合成',
          position: { x: 700, y: 60 },
          config: {
            provider: 'auto',
            voice: '',
            speed: 1.08,
            silenceThresholdDb: -38,
            maxInternalPauseMs: 240,
            forceRegenerate: false,
          },
          inputs: {
            script: '{{ai_script.script}}',
          },
        },
        {
          id: 'iter_visuals',
          type: 'control.iterator',
          label: '批量逐镜 AI 生图容器',
          position: { x: 700, y: 250 },
          size: { width: 390, height: 220 },
          config: {
            itemsExpr: '{{ai_script.sentences}}',
            concurrency: 2,
            maxItems: 6,
            errorStrategy: 'skip-failed',
          },
          inputs: {
            items: '{{ai_script.sentences}}',
          },
        },
        {
          id: 'ai_img_item',
          type: 'media.ai-image',
          label: 'AI 概念配图生成',
          parentId: 'iter_visuals',
          position: { x: 34, y: 74 },
          config: {
            promptTemplate: '{{item.note}} {{item.text}}',
            style: 'minimalist cyber studio tech illustration, crisp 16:9 lighting',
            adapter: 'auto',
            size: '1792x1024',
            model: '',
            reuseCached: true,
          },
        },
        {
          id: 'storyboard_plan',
          type: 'editor.storyboard-plan',
          label: 'AI / 智能分镜编排',
          position: { x: 1180, y: 190 },
          config: {
            mode: 'auto',
            theme: 'cyber-emerald',
            aspectRatio: '16:9',
            instruction: '结合 AI 生成配图与口播节奏构建高质感画面',
            overwriteExisting: true,
            profileId: 'default',
          },
          inputs: {
            timeline: '{{voice_tts.timeline}}',
            extraAssets: '{{iter_visuals.assets}}',
          },
        },
        {
          id: 'storyboard_edit',
          type: 'editor.storyboard-edit',
          label: '分镜校验与精剪工作台',
          position: { x: 1530, y: 190 },
          config: {
            strictValidation: true,
            autoSyncRemotion: false,
          },
          inputs: {
            editPlan: '{{storyboard_plan.editPlan}}',
            timeline: '{{voice_tts.timeline}}',
          },
        },
        {
          id: 'video_render',
          type: 'editor.video-render',
          label: 'Remotion 视频渲染导出',
          position: { x: 1880, y: 190 },
          config: {
            preset: 'draft',
            outputName: '',
            crf: 22,
            autoSnapshot: true,
          },
          inputs: {
            editPlan: '{{storyboard_edit.editPlan}}',
            timeline: '{{voice_tts.timeline}}',
          },
        },
        {
          id: 'end',
          type: 'control.end',
          label: '成片输出',
          position: { x: 2220, y: 190 },
          config: {
            outputMappings: [
              { key: 'script', label: 'AI 口播文案', valueExpr: '{{ai_script.script}}' },
              { key: 'timeline', label: '配音时间轴', valueExpr: '{{voice_tts.timeline}}' },
              { key: 'generatedAssets', label: 'AI 配图集合', valueExpr: '{{iter_visuals.assets}}' },
              { key: 'video', label: '成片 MP4', valueExpr: '{{video_render.video}}' },
            ],
          },
          inputs: {
            video: '{{video_render.video}}',
            editPlan: '{{storyboard_edit.editPlan}}',
            timeline: '{{voice_tts.timeline}}',
            script: '{{ai_script.script}}',
          },
        },
      ],
      edges: [
        { id: 'e-start-script', source: 'start', sourceHandle: 'topic', target: 'ai_script', targetHandle: 'topic' },
        { id: 'e-script-tts', source: 'ai_script', sourceHandle: 'script', target: 'voice_tts', targetHandle: 'script' },
        { id: 'e-script-iter', source: 'ai_script', sourceHandle: 'sentences', target: 'iter_visuals', targetHandle: 'items' },
        { id: 'e-tts-plan', source: 'voice_tts', sourceHandle: 'timeline', target: 'storyboard_plan', targetHandle: 'timeline' },
        { id: 'e-iter-plan', source: 'iter_visuals', sourceHandle: 'assets', target: 'storyboard_plan', targetHandle: 'extraAssets' },
        { id: 'e-plan-edit', source: 'storyboard_plan', sourceHandle: 'editPlan', target: 'storyboard_edit', targetHandle: 'editPlan' },
        { id: 'e-edit-render', source: 'storyboard_edit', sourceHandle: 'editPlan', target: 'video_render', targetHandle: 'editPlan' },
        { id: 'e-render-end', source: 'video_render', sourceHandle: 'video', target: 'end', targetHandle: 'video' },
      ],
    },
  };
}
