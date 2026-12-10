import { PipelineTemplate } from '../../types/index.js';

export const CLASSIC_TEMPLATE_ID = 'classic-code-as-video';

export function buildClassicCodeAsVideoTemplate(): PipelineTemplate {
  const ts = '2026-01-01T00:00:00.000Z';
  return {
    id: CLASSIC_TEMPLATE_ID,
    name: '经典四步全链路（原流程标准版）',
    nameEn: 'Classic Code-as-Video 4-Stage Pipeline',
    description:
      '将 CooDance 经典四步生产流程模块化重构：口播脚本解析 → 配音合成与素材场记/工坊三路并行 → 智能分镜编排 → 5 轨时间轴人工精剪断点 → Remotion 1080p60 渲染导出。',
    descriptionEn:
      'Modularized version of the classic CooDance workflow: Script -> parallel TTS + Asset Inspect + Workshop -> Storyboard Plan -> Visual Review Workbench -> Remotion MP4 Render.',
    category: 'official',
    tags: ['官方标准', '16:9', '人工精剪', '经典流程'],
    icon: 'Film',
    version: '2.0.0',
    createdAt: ts,
    updatedAt: ts,
    graph: {
      name: '经典四步全链路',
      description: '标准 Code-as-Video 自动化视频生产主流程',
      version: '2.0.0',
      sourceTemplateId: CLASSIC_TEMPLATE_ID,
      viewport: { x: 24, y: 40, zoom: 0.78 },
      nodes: [
        {
          id: 'start',
          type: 'control.start',
          label: '开始 / 工程参数',
          position: { x: 40, y: 210 },
          config: {
            topic: 'CooDance 自动化视频演示',
            theme: 'obsidian-studio',
            aspectRatio: '16:9',
            variables: [],
          },
        },
        {
          id: 'script_editor',
          type: 'script.editor',
          label: '口播文案编辑与解析',
          position: { x: 350, y: 210 },
          config: {
            preferWorkspaceFile: true,
            sentencePauseMs: 220,
            paragraphPauseMs: 560,
          },
        },
        {
          id: 'voice_tts',
          type: 'voice.tts',
          label: 'TTS 语音合成与气口裁切',
          position: { x: 690, y: 40 },
          config: {
            provider: 'auto',
            voice: '',
            speed: 1.05,
            silenceThresholdDb: -38,
            maxInternalPauseMs: 240,
            forceRegenerate: false,
          },
          inputs: {
            script: '{{script_editor.script}}',
          },
        },
        {
          id: 'asset_inspect',
          type: 'media.asset-inspect',
          label: '素材导入与 FFprobe 场记',
          position: { x: 690, y: 220 },
          config: {
            thumbsPerVideo: 6,
            thumbWidth: 480,
          },
        },
        {
          id: 'asset_workshop',
          type: 'media.asset-workshop',
          label: '内置素材工坊 (Logo/Lottie/SFX)',
          position: { x: 690, y: 400 },
          config: {
            logos: [],
            lotties: ['pulse-ring', 'check-badge'],
            sfxPresets: ['whoosh', 'pop', 'chime', 'success'],
          },
        },
        {
          id: 'storyboard_plan',
          type: 'editor.storyboard-plan',
          label: 'AI / 智能分镜编排',
          position: { x: 1060, y: 210 },
          config: {
            mode: 'auto',
            theme: 'obsidian-studio',
            aspectRatio: '16:9',
            instruction: '',
            overwriteExisting: false,
            profileId: 'default',
          },
          inputs: {
            timeline: '{{voice_tts.timeline}}',
            assets: '{{asset_inspect.manifest}}',
          },
        },
        {
          id: 'storyboard_edit',
          type: 'editor.storyboard-edit',
          label: '分镜校验与 5 轨精剪工作台',
          position: { x: 1410, y: 210 },
          config: {
            strictValidation: true,
            autoSyncRemotion: false,
          },
          inputs: {
            editPlan: '{{storyboard_plan.editPlan}}',
            timeline: '{{voice_tts.timeline}}',
          },
          reviewBreakpoint: {
            pauseBefore: true,
            pauseAfter: false,
            note: '分镜编排已就绪：可点击「展开工作台」在 5 轨时间轴精调推镜与标注，完成后点击继续渲染。',
          },
        },
        {
          id: 'video_render',
          type: 'editor.video-render',
          label: 'Remotion 成片渲染导出',
          position: { x: 1760, y: 210 },
          config: {
            preset: 'production',
            outputName: '',
            crf: 18,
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
          label: '成品交付输出',
          position: { x: 2100, y: 210 },
          config: {
            outputMappings: [
              { key: 'script', label: '口播文案', valueExpr: '{{script_editor.script}}' },
              { key: 'timeline', label: '配音时间轴', valueExpr: '{{voice_tts.timeline}}' },
              { key: 'editPlan', label: '分镜方案', valueExpr: '{{storyboard_edit.editPlan}}' },
              { key: 'video', label: '成片视频', valueExpr: '{{video_render.video}}' },
            ],
          },
          inputs: {
            video: '{{video_render.video}}',
            editPlan: '{{storyboard_edit.editPlan}}',
            timeline: '{{voice_tts.timeline}}',
            script: '{{script_editor.script}}',
          },
        },
      ],
      edges: [
        { id: 'e-start-script', source: 'start', target: 'script_editor' },
        { id: 'e-start-workshop', source: 'start', target: 'asset_workshop' },
        { id: 'e-script-tts', source: 'script_editor', sourceHandle: 'script', target: 'voice_tts', targetHandle: 'script' },
        { id: 'e-script-inspect', source: 'script_editor', target: 'asset_inspect' },
        { id: 'e-tts-plan', source: 'voice_tts', sourceHandle: 'timeline', target: 'storyboard_plan', targetHandle: 'timeline' },
        { id: 'e-inspect-plan', source: 'asset_inspect', sourceHandle: 'manifest', target: 'storyboard_plan', targetHandle: 'assets' },
        { id: 'e-workshop-plan', source: 'asset_workshop', sourceHandle: 'manifest', target: 'storyboard_plan', targetHandle: 'extraAssets' },
        { id: 'e-plan-edit', source: 'storyboard_plan', sourceHandle: 'editPlan', target: 'storyboard_edit', targetHandle: 'editPlan' },
        { id: 'e-edit-render', source: 'storyboard_edit', sourceHandle: 'editPlan', target: 'video_render', targetHandle: 'editPlan' },
        { id: 'e-render-end', source: 'video_render', sourceHandle: 'video', target: 'end', targetHandle: 'video' },
      ],
    },
  };
}
