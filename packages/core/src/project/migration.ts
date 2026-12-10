import fs from 'node:fs';
import path from 'node:path';
import {
  AudioTimeline,
  EditPlan,
  ProjectManifest,
  VideoThemeId,
} from '../types/index.js';
import {
  ProjectPaths,
  ensurePipelineDirs,
  ensureProjectDirs,
  resolvePipelinePaths,
  toPosixPath,
} from '../infra/paths.js';
import { createProjectSnapshot } from '../infra/snapshot.js';
import {
  buildClassicCodeAsVideoTemplate,
  instantiateGraphFromTemplate,
} from '../templates/index.js';
import { createInitialPipelineState, savePipelineState } from '../engine/stateStore.js';

export function isLegacyFlatProject(paths: ProjectPaths): boolean {
  if (!fs.existsSync(paths.root) || fs.existsSync(paths.projectFile)) return false;
  return (
    fs.existsSync(path.join(paths.root, 'script.txt')) ||
    fs.existsSync(path.join(paths.root, 'edit_plan.json'))
  );
}

/**
 * Automatically snapshots and migrates a v1.3.1 flat project directory into the v2.0
 * multi-pipeline layout (`project.json` + `pipelines/default/`), preserving shared
 * `assets/` and `cache/tts/` in place.
 */
export async function ensureProjectMigrated(paths: ProjectPaths): Promise<ProjectManifest> {
  if (fs.existsSync(paths.projectFile)) {
    return JSON.parse(fs.readFileSync(paths.projectFile, 'utf8')) as ProjectManifest;
  }

  if (!fs.existsSync(paths.root)) {
    throw new Error(`Project "${paths.slug}" not found.`);
  }

  ensureProjectDirs(paths);

  if (isLegacyFlatProject(paths)) {
    await createProjectSnapshot(
      paths,
      'Auto-backup before migrating v1.3.1 project to v2.0 multi-pipeline',
    ).catch(() => {});
  }

  const now = new Date().toISOString();
  let title = paths.slug;
  let theme: VideoThemeId = 'obsidian-studio';

  const legacyEditPlanFile = path.join(paths.root, 'edit_plan.json');
  const legacyScriptFile = path.join(paths.root, 'script.txt');
  const legacyVoiceFile = path.join(paths.root, 'build', 'voiceover.mp3');
  const legacyTimelineFile = path.join(paths.root, 'build', 'audio_timeline.json');
  const legacySrtFile = path.join(paths.root, 'build', 'subtitles.srt');
  const legacyOutDir = path.join(paths.root, 'out');

  let parsedPlan: EditPlan | null = null;
  if (fs.existsSync(legacyEditPlanFile)) {
    try {
      parsedPlan = JSON.parse(fs.readFileSync(legacyEditPlanFile, 'utf8')) as EditPlan;
      title = parsedPlan.videoMeta?.title || title;
      theme = parsedPlan.theme || theme;
    } catch {
      // keep fallback title/theme
    }
  }

  const pipelineId = 'default';
  const pipelinePaths = resolvePipelinePaths(paths, pipelineId);
  ensurePipelineDirs(pipelinePaths);

  const template = buildClassicCodeAsVideoTemplate();
  const graph = instantiateGraphFromTemplate(template, pipelineId, {
    name: '默认主流程（经典四步）',
    description: '由旧版工程自动迁移的经典四步全链路流水线',
    theme,
    topic: title,
  });
  fs.writeFileSync(pipelinePaths.pipelineFile, JSON.stringify(graph, null, 2), 'utf8');

  const state = createInitialPipelineState(graph);

  // Move / copy legacy artifacts into pipelines/default/workspace/
  if (fs.existsSync(legacyScriptFile)) {
    const scriptText = fs.readFileSync(legacyScriptFile, 'utf8');
    fs.writeFileSync(pipelinePaths.scriptFile, scriptText, 'utf8');
    fs.unlinkSync(legacyScriptFile);
    state.nodeStates.script_editor = {
      nodeId: 'script_editor',
      status: 'succeeded',
      completedAt: now,
      message: '已从旧工程迁移 script.txt',
      outputs: { script: scriptText },
    };
  }

  if (fs.existsSync(legacyEditPlanFile)) {
    const rawPlan = fs.readFileSync(legacyEditPlanFile, 'utf8');
    fs.writeFileSync(pipelinePaths.editPlanFile, rawPlan, 'utf8');
    fs.unlinkSync(legacyEditPlanFile);
    if (parsedPlan) {
      state.nodeStates.storyboard_plan = {
        nodeId: 'storyboard_plan',
        status: 'succeeded',
        completedAt: now,
        message: `已迁移 ${parsedPlan.scenes?.length || 0} 个分镜`,
        outputs: { editPlan: parsedPlan, sceneCount: parsedPlan.scenes?.length || 0 },
      };
      state.nodeStates.storyboard_edit = {
        nodeId: 'storyboard_edit',
        status: 'succeeded',
        completedAt: now,
        message: '已迁移分镜方案',
        outputs: { editPlan: parsedPlan, sceneCount: parsedPlan.scenes?.length || 0 },
      };
    }
  }

  if (fs.existsSync(legacyVoiceFile)) {
    fs.copyFileSync(legacyVoiceFile, pipelinePaths.voiceoverFile);
    fs.unlinkSync(legacyVoiceFile);
  }
  if (fs.existsSync(legacySrtFile)) {
    fs.copyFileSync(legacySrtFile, pipelinePaths.subtitlesFile);
    fs.unlinkSync(legacySrtFile);
  }
  if (fs.existsSync(legacyTimelineFile)) {
    try {
      const tl = JSON.parse(fs.readFileSync(legacyTimelineFile, 'utf8')) as AudioTimeline;
      tl.voiceoverFile = toPosixPath(path.relative(paths.root, pipelinePaths.voiceoverFile));
      tl.subtitlesFile = toPosixPath(path.relative(paths.root, pipelinePaths.subtitlesFile));
      fs.writeFileSync(pipelinePaths.audioTimelineFile, JSON.stringify(tl, null, 2), 'utf8');
      state.nodeStates.voice_tts = {
        nodeId: 'voice_tts',
        status: 'succeeded',
        completedAt: now,
        message: `已迁移配音时间轴 (${tl.totalDurationSec.toFixed(1)}s)`,
        outputs: {
          timeline: tl,
          voiceoverFile: tl.voiceoverFile,
          subtitlesFile: tl.subtitlesFile,
          durationSec: tl.totalDurationSec,
        },
      };
    } catch {
      fs.copyFileSync(legacyTimelineFile, pipelinePaths.audioTimelineFile);
    }
    fs.unlinkSync(legacyTimelineFile);
  }

  if (fs.existsSync(legacyOutDir)) {
    for (const file of fs.readdirSync(legacyOutDir)) {
      const src = path.join(legacyOutDir, file);
      const dst = path.join(pipelinePaths.outDir, file);
      if (fs.statSync(src).isFile()) {
        fs.copyFileSync(src, dst);
        fs.unlinkSync(src);
      }
    }
    try {
      fs.rmdirSync(legacyOutDir);
    } catch {
      // ignore if non-empty
    }
  }

  savePipelineState(pipelinePaths, state);

  const manifest: ProjectManifest = {
    schemaVersion: 2,
    slug: paths.slug,
    title,
    defaultTheme: theme,
    defaultPipelineId: pipelineId,
    createdAt: now,
    updatedAt: now,
    pipelines: [
      {
        id: pipelineId,
        name: graph.name,
        description: graph.description,
        sourceTemplateId: graph.sourceTemplateId,
        createdAt: now,
        updatedAt: now,
      },
    ],
  };

  fs.writeFileSync(paths.projectFile, JSON.stringify(manifest, null, 2), 'utf8');
  return manifest;
}
