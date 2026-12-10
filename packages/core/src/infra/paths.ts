import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export interface ProjectPaths {
  root: string;
  slug: string;
  projectFile: string;
  snapshotsDoc: string;
  /** Shared project-level asset library */
  assetsDir: string;
  aiImagesDir: string;
  aiVideosDir: string;
  logosDir: string;
  lottieDir: string;
  sfxDir: string;
  /** Shared project-level caches (e.g., SHA-256 per-sentence TTS cache) */
  cacheDir: string;
  ttsCacheDir: string;
  /** Shared asset inspection metadata & thumbnails */
  buildDir: string;
  thumbsDir: string;
  assetsManifestFile: string;
  /** Multi-pipeline directory */
  pipelinesDir: string;
  /** Legacy/scoped active workspace files (overrideable per pipeline via resolvePipelinePaths) */
  scriptFile: string;
  editPlanFile: string;
  voiceoverFile: string;
  audioTimelineFile: string;
  subtitlesFile: string;
  outDir: string;
  /** Optional active pipeline id when scoped */
  pipelineId?: string;
}

export interface PipelinePaths {
  projectRoot: string;
  projectSlug: string;
  pipelineId: string;
  root: string;
  pipelineFile: string;
  stateFile: string;
  workspaceDir: string;
  scriptFile: string;
  editPlanFile: string;
  buildDir: string;
  voiceoverFile: string;
  audioTimelineFile: string;
  subtitlesFile: string;
  runsDir: string;
  outDir: string;
}

export function sanitizeSlug(input: string): string {
  const cleaned = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  if (!cleaned) {
    throw new Error('Invalid identifier: must contain alphanumeric or Chinese characters.');
  }
  if (cleaned.includes('..') || cleaned.includes('/') || cleaned.includes('\\')) {
    throw new Error('Invalid identifier: path traversal is not allowed.');
  }
  return cleaned;
}

export function sanitizePipelineId(input: string): string {
  return sanitizeSlug(input);
}

export function getDefaultWorkspaceDir(): string {
  if (process.env.COODANCE_WORKSPACE) {
    return path.resolve(process.env.COODANCE_WORKSPACE);
  }
  return path.join(os.homedir(), 'CooDanceProjects');
}

export function getConfigDir(): string {
  if (process.env.COODANCE_CONFIG_DIR) {
    return path.resolve(process.env.COODANCE_CONFIG_DIR);
  }
  return path.join(os.homedir(), '.coodance');
}

export function getUserTemplatesDir(): string {
  if (process.env.COODANCE_TEMPLATES_DIR) {
    return path.resolve(process.env.COODANCE_TEMPLATES_DIR);
  }
  return path.join(getConfigDir(), 'templates');
}

export function resolveProjectPaths(workspaceDir: string, slug: string): ProjectPaths {
  const safeSlug = sanitizeSlug(slug);
  const root = path.resolve(workspaceDir, safeSlug);
  const normalizedWorkspace = path.resolve(workspaceDir);
  if (!root.startsWith(normalizedWorkspace + path.sep) && root !== normalizedWorkspace) {
    throw new Error('Resolved project directory escapes workspace.');
  }
  const assetsDir = path.join(root, 'assets');
  const cacheDir = path.join(root, 'cache');
  const buildDir = path.join(root, 'build');
  const outDir = path.join(root, 'out');
  const pipelinesDir = path.join(root, 'pipelines');

  return {
    root,
    slug: safeSlug,
    projectFile: path.join(root, 'project.json'),
    snapshotsDoc: path.join(root, 'SNAPSHOTS.md'),
    assetsDir,
    aiImagesDir: path.join(assetsDir, 'ai-images'),
    aiVideosDir: path.join(assetsDir, 'ai-videos'),
    logosDir: path.join(assetsDir, 'logos'),
    lottieDir: path.join(assetsDir, 'lottie'),
    sfxDir: path.join(assetsDir, 'sfx'),
    cacheDir,
    ttsCacheDir: path.join(cacheDir, 'tts'),
    buildDir,
    thumbsDir: path.join(buildDir, 'thumbs'),
    assetsManifestFile: path.join(buildDir, 'assets_manifest.json'),
    pipelinesDir,
    scriptFile: path.join(root, 'script.txt'),
    editPlanFile: path.join(root, 'edit_plan.json'),
    voiceoverFile: path.join(buildDir, 'voiceover.mp3'),
    audioTimelineFile: path.join(buildDir, 'audio_timeline.json'),
    subtitlesFile: path.join(buildDir, 'subtitles.srt'),
    outDir,
  };
}

export function resolvePipelinePaths(projectPaths: ProjectPaths, pipelineId: string): PipelinePaths {
  const safeId = sanitizePipelineId(pipelineId);
  const root = path.resolve(projectPaths.pipelinesDir, safeId);
  const basePipelines = path.resolve(projectPaths.pipelinesDir);
  if (!root.startsWith(basePipelines + path.sep) && root !== basePipelines) {
    throw new Error('Resolved pipeline directory escapes project pipelines directory.');
  }
  const workspaceDir = path.join(root, 'workspace');
  const buildDir = path.join(workspaceDir, 'build');
  return {
    projectRoot: projectPaths.root,
    projectSlug: projectPaths.slug,
    pipelineId: safeId,
    root,
    pipelineFile: path.join(root, 'pipeline.json'),
    stateFile: path.join(root, 'state.json'),
    workspaceDir,
    scriptFile: path.join(workspaceDir, 'script.txt'),
    editPlanFile: path.join(workspaceDir, 'edit_plan.json'),
    buildDir,
    voiceoverFile: path.join(buildDir, 'voiceover.mp3'),
    audioTimelineFile: path.join(buildDir, 'audio_timeline.json'),
    subtitlesFile: path.join(buildDir, 'subtitles.srt'),
    runsDir: path.join(root, 'runs'),
    outDir: path.join(root, 'out'),
  };
}

/**
 * Returns a `ProjectPaths` view scoped to a specific pipeline's isolated workspace (`script.txt`,
 * `edit_plan.json`, `voiceover.mp3`, `audio_timeline.json`, `subtitles.srt`, `out/`) while keeping
 * project-level shared `root`, `assetsDir`, `ttsCacheDir`, `thumbsDir`, and `assetsManifestFile`.
 */
export function scopePathsToPipeline(
  projectPaths: ProjectPaths,
  pipelineId: string,
): { projectPaths: ProjectPaths; pipelinePaths: PipelinePaths; scopedPaths: ProjectPaths } {
  const pipelinePaths = resolvePipelinePaths(projectPaths, pipelineId);
  const scopedPaths: ProjectPaths = {
    ...projectPaths,
    pipelineId: pipelinePaths.pipelineId,
    scriptFile: pipelinePaths.scriptFile,
    editPlanFile: pipelinePaths.editPlanFile,
    voiceoverFile: pipelinePaths.voiceoverFile,
    audioTimelineFile: pipelinePaths.audioTimelineFile,
    subtitlesFile: pipelinePaths.subtitlesFile,
    outDir: pipelinePaths.outDir,
  };
  return { projectPaths, pipelinePaths, scopedPaths };
}

export function ensureProjectDirs(paths: ProjectPaths): void {
  const dirs = [
    paths.root,
    paths.assetsDir,
    paths.aiImagesDir,
    paths.aiVideosDir,
    paths.logosDir,
    paths.lottieDir,
    paths.sfxDir,
    paths.cacheDir,
    paths.ttsCacheDir,
    paths.buildDir,
    paths.thumbsDir,
    paths.pipelinesDir,
  ];
  for (const dir of dirs) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function ensurePipelineDirs(pipelinePaths: PipelinePaths): void {
  const dirs = [
    pipelinePaths.root,
    pipelinePaths.workspaceDir,
    pipelinePaths.buildDir,
    pipelinePaths.runsDir,
    pipelinePaths.outDir,
  ];
  for (const dir of dirs) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function resolveSafeProjectFile(projectRoot: string, relativeFilePath: string): string {
  const normalizedRel = relativeFilePath.replace(/\\/g, '/').replace(/^\/+/, '');
  const full = path.resolve(projectRoot, normalizedRel);
  const base = path.resolve(projectRoot);
  if (full !== base && !full.startsWith(base + path.sep)) {
    throw new Error(`Unsafe file path outside project root: ${relativeFilePath}`);
  }
  return full;
}

export function toPosixPath(p: string): string {
  return p.split(path.sep).join('/');
}
