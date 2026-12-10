import { ModuleCategory, NodeModuleMeta, NodeTypeId } from '../types/index.js';
import { NodeModuleDefinition } from './contract.js';
import { startNodeModule } from './control/startNode.js';
import { endNodeModule } from './control/endNode.js';
import { conditionNodeModule } from './control/conditionNode.js';
import { iteratorNodeModule } from './control/iteratorNode.js';
import { aiScriptGenNodeModule } from './script/aiScriptGenNode.js';
import { scriptEditorNodeModule } from './script/scriptEditorNode.js';
import { ttsNodeModule } from './voice/ttsNode.js';
import { aiImageGenNodeModule } from './media/aiImageGenNode.js';
import { aiVideoGenNodeModule } from './media/aiVideoGenNode.js';
import { assetInspectNodeModule } from './media/assetInspectNode.js';
import { assetWorkshopNodeModule } from './media/assetWorkshopNode.js';
import { storyboardPlanNodeModule } from './editor/storyboardPlanNode.js';
import { storyboardEditNodeModule } from './editor/storyboardEditNode.js';
import { videoRenderNodeModule } from './editor/videoRenderNode.js';

export interface ModuleCategoryMeta {
  id: ModuleCategory;
  title: string;
  titleEn: string;
  description: string;
  accentColor: string;
}

export const MODULE_CATEGORIES: ModuleCategoryMeta[] = [
  {
    id: 'control',
    title: '流程控制',
    titleEn: 'Flow Control',
    description: '开始/输入、结束/输出、条件分支 (IF/ELSE) 与批量遍历容器 (Iterator)',
    accentColor: '#10b981',
  },
  {
    id: 'script',
    title: '文案生成',
    titleEn: 'Script Generation',
    description: 'AI 主题口播文案撰写与结构化脚本编辑解析',
    accentColor: '#f59e0b',
  },
  {
    id: 'voice',
    title: '语音输出',
    titleEn: 'Voice & TTS',
    description: '豆包 2.0 / Edge / 离线 TTS 合成、SHA-256 增量缓存与 10ms RMS 气口裁切',
    accentColor: '#3b82f6',
  },
  {
    id: 'media',
    title: 'AI 生成素材与工坊',
    titleEn: 'AI Media & Assets',
    description: 'AI 生图、AI 生视频、FFprobe 场记抽帧与 Logo / Lottie / DSP 音效工坊',
    accentColor: '#a855f7',
  },
  {
    id: 'editor',
    title: '视频编辑剪辑',
    titleEn: 'Video Editing & Render',
    description: 'AI/确定性分镜编排、5 轨时间轴精剪与 Remotion 1080p60 渲染导出',
    accentColor: '#ec4899',
  },
];

export class ModuleRegistry {
  private definitions = new Map<NodeTypeId, NodeModuleDefinition>();

  constructor(initialModules: NodeModuleDefinition[] = []) {
    for (const mod of initialModules) {
      this.register(mod);
    }
  }

  register(definition: NodeModuleDefinition): void {
    this.definitions.set(definition.meta.type, definition);
  }

  get(type: NodeTypeId): NodeModuleDefinition | undefined {
    return this.definitions.get(type);
  }

  require(type: NodeTypeId): NodeModuleDefinition {
    const def = this.definitions.get(type);
    if (!def) {
      throw new Error(`Unknown pipeline node type: "${type}"`);
    }
    return def;
  }

  listDefinitions(): NodeModuleDefinition[] {
    return Array.from(this.definitions.values());
  }

  listCatalog(): NodeModuleMeta[] {
    return this.listDefinitions().map((d) => d.meta);
  }

  listByCategory(category: ModuleCategory): NodeModuleMeta[] {
    return this.listCatalog().filter((m) => m.category === category);
  }
}

export const BUILTIN_NODE_MODULES: NodeModuleDefinition[] = [
  startNodeModule,
  conditionNodeModule,
  iteratorNodeModule,
  endNodeModule,
  aiScriptGenNodeModule,
  scriptEditorNodeModule,
  ttsNodeModule,
  aiImageGenNodeModule,
  aiVideoGenNodeModule,
  assetInspectNodeModule,
  assetWorkshopNodeModule,
  storyboardPlanNodeModule,
  storyboardEditNodeModule,
  videoRenderNodeModule,
];

export const defaultModuleRegistry = new ModuleRegistry(BUILTIN_NODE_MODULES);
