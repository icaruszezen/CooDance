import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ProjectPaths, resolveSafeProjectFile, toPosixPath } from './paths.js';
import { SnapshotEntry } from '../types/index.js';

const execFileAsync = promisify(execFile);
const projectGitLocks = new Map<string, Promise<unknown>>();

function withProjectGitLock<T>(projectRoot: string, task: () => Promise<T>): Promise<T> {
  const key = path.resolve(projectRoot);
  const prev = projectGitLocks.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(task);
  projectGitLocks.set(key, next);
  next.finally(() => {
    if (projectGitLocks.get(key) === next) {
      projectGitLocks.delete(key);
    }
  });
  return next;
}

async function runGit(cwd: string, args: string[], trimOutput = true): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
    },
  });
  return trimOutput ? stdout.trim() : stdout;
}

const PROJECT_GITIGNORE = `# Rendered final videos & heavy media caches (ignored from Git snapshots)
out/
pipelines/*/out/
pipelines/*/runs/
pipelines/*/workspace/build/voiceover.mp3
cache/
build/thumbs/
build/voiceover.mp3
*.tmp.wav
.DS_Store
Thumbs.db
`;

export async function ensureProjectGitRepo(paths: ProjectPaths): Promise<void> {
  const gitDir = path.join(paths.root, '.git');
  const ignoreFile = path.join(paths.root, '.gitignore');

  if (!fs.existsSync(ignoreFile)) {
    fs.writeFileSync(ignoreFile, PROJECT_GITIGNORE, 'utf8');
  } else {
    const existing = fs.readFileSync(ignoreFile, 'utf8');
    if (!existing.includes('pipelines/*/out/')) {
      fs.appendFileSync(
        ignoreFile,
        '\n# v2 multi-pipeline artifacts\npipelines/*/out/\npipelines/*/runs/\npipelines/*/workspace/build/voiceover.mp3\n',
        'utf8',
      );
    }
  }

  if (!fs.existsSync(gitDir)) {
    await runGit(paths.root, ['init', '-b', 'main']).catch(async () => {
      await runGit(paths.root, ['init']);
    });
    try {
      await runGit(paths.root, ['config', 'user.name']);
    } catch {
      await runGit(paths.root, ['config', 'user.name', 'CooDance Studio']);
    }
    try {
      await runGit(paths.root, ['config', 'user.email']);
    } catch {
      await runGit(paths.root, ['config', 'user.email', 'studio@coodance.local']);
    }
  }
}

function formatSnapTag(date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `snap-${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}

function appendSnapshotDoc(paths: ProjectPaths, entry: SnapshotEntry): void {
  const header = `# Version Snapshots (${paths.slug})\n\n| Tag | Commit | Date | Note |\n| :--- | :--- | :--- | :--- |\n`;
  if (!fs.existsSync(paths.snapshotsDoc)) {
    fs.writeFileSync(paths.snapshotsDoc, header, 'utf8');
  }
  const safeMsg = entry.message.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  const row = `| \`${entry.tag}\` | \`${entry.commit}\` | ${entry.date} | ${safeMsg} |\n`;
  fs.appendFileSync(paths.snapshotsDoc, row, 'utf8');
}

export async function createProjectSnapshot(
  paths: ProjectPaths,
  note = 'Manual snapshot',
): Promise<SnapshotEntry> {
  return withProjectGitLock(paths.root, () => createProjectSnapshotUnlocked(paths, note));
}

async function createProjectSnapshotUnlocked(
  paths: ProjectPaths,
  note = 'Manual snapshot',
): Promise<SnapshotEntry> {
  await ensureProjectGitRepo(paths);

  const now = new Date();
  let tag = formatSnapTag(now);

  const existingTags = (await runGit(paths.root, ['tag', '-l', `${tag}*`]).catch(() => ''))
    .split(/\r?\n/)
    .filter(Boolean);
  if (existingTags.includes(tag)) {
    let suffix = String(now.getMilliseconds()).padStart(3, '0');
    let candidate = `${tag}-${suffix}`;
    let counter = 1;
    while (existingTags.includes(candidate)) {
      candidate = `${tag}-${suffix}-${counter++}`;
    }
    tag = candidate;
  }

  await runGit(paths.root, ['add', '-A']);
  const status = await runGit(paths.root, ['status', '--porcelain']);
  const filesChanged = status ? status.split(/\r?\n/).filter(Boolean).length : 0;

  let commitHash = '';
  try {
    await runGit(paths.root, ['commit', '--allow-empty', '-m', `[${tag}] ${note}`]);
    commitHash = await runGit(paths.root, ['rev-parse', '--short', 'HEAD']);
  } catch (err) {
    throw new Error(
      `Failed to commit snapshot: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const entry: SnapshotEntry = {
    tag,
    commit: commitHash,
    date: now.toISOString(),
    message: note,
    filesChanged,
  };

  appendSnapshotDoc(paths, entry);
  await runGit(paths.root, ['add', 'SNAPSHOTS.md']);
  await runGit(paths.root, ['commit', '--amend', '--no-edit']);
  entry.commit = await runGit(paths.root, ['rev-parse', '--short', 'HEAD']);

  await runGit(paths.root, ['tag', '-a', tag, '-m', note]);

  return entry;
}

export async function listProjectSnapshots(paths: ProjectPaths): Promise<SnapshotEntry[]> {
  if (!fs.existsSync(path.join(paths.root, '.git'))) {
    return [];
  }
  try {
    const out = await runGit(paths.root, [
      'for-each-ref',
      '--sort=-creatordate',
      '--format=%(refname:short)|||%(objectname:short)|||%(creatordate:iso-strict)|||%(contents:subject)',
      'refs/tags/snap-*',
    ]);
    if (!out) return [];
    return out
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const [tag, commit, date, message] = line.split('|||');
        return {
          tag: tag || '',
          commit: commit || '',
          date: date || '',
          message: message || '',
        };
      });
  } catch {
    return [];
  }
}

function assertSafeSnapshotTag(tag: string): string {
  const trimmed = (tag || '').trim();
  if (!trimmed || trimmed.startsWith('-') || /[\s\0]/.test(trimmed)) {
    throw new Error(`Invalid snapshot tag: ${tag}`);
  }
  return trimmed;
}

export async function snapshotTagExists(paths: ProjectPaths, tag: string): Promise<boolean> {
  const safeTag = assertSafeSnapshotTag(tag);
  if (!fs.existsSync(path.join(paths.root, '.git'))) {
    return false;
  }
  const tagCheck = await runGit(paths.root, ['tag', '-l', '--', safeTag]).catch(() => '');
  return tagCheck.split(/\r?\n/).includes(safeTag);
}

export async function getSnapshotDiff(
  paths: ProjectPaths,
  tag: string,
): Promise<{ stat: string; patch: string; files: string[] }> {
  const safeTag = assertSafeSnapshotTag(tag);
  await ensureProjectGitRepo(paths);
  const exists = await snapshotTagExists(paths, safeTag);
  if (!exists) {
    throw new Error(`Snapshot tag not found: ${safeTag}`);
  }
  const stat = await runGit(paths.root, ['diff', '--stat', safeTag, '--']).catch(() => '');
  const patch = await runGit(paths.root, ['diff', safeTag, '--']).catch(() => '');
  const filesRaw = await runGit(paths.root, ['ls-tree', '-r', '-z', '--name-only', safeTag], false).catch(() => '');
  const files = filesRaw.split('\0').filter(Boolean);
  return {
    stat,
    patch: patch.slice(0, 60000),
    files,
  };
}

export async function restoreProjectSnapshot(
  paths: ProjectPaths,
  tag: string,
  filePath?: string,
): Promise<{ restoredTag: string; filePath?: string; backupTag: string }> {
  const safeTag = assertSafeSnapshotTag(tag);
  let safeRelFile: string | undefined;
  if (filePath !== undefined && filePath !== '') {
    const resolvedFull = resolveSafeProjectFile(paths.root, filePath);
    const rel = toPosixPath(path.relative(paths.root, resolvedFull));
    if (!rel || rel.startsWith('..')) {
      throw new Error(`Unsafe restore file path outside project root: ${filePath}`);
    }
    safeRelFile = rel;
  }

  return withProjectGitLock(paths.root, async () => {
    await ensureProjectGitRepo(paths);

    const tagCheck = await runGit(paths.root, ['tag', '-l', '--', safeTag]);
    if (!tagCheck.split(/\r?\n/).includes(safeTag)) {
      throw new Error(`Snapshot tag not found: ${safeTag}`);
    }

    const backup = await createProjectSnapshotUnlocked(
      paths,
      safeRelFile
        ? `Auto-backup before restoring ${safeRelFile} from ${safeTag}`
        : `Auto-backup before full restore to ${safeTag}`,
    );

    if (safeRelFile) {
      await runGit(paths.root, ['checkout', safeTag, '--', safeRelFile]);
    } else {
      const trackedInTag = (
        await runGit(paths.root, ['ls-tree', '-r', '-z', '--name-only', safeTag], false)
      )
        .split('\0')
        .filter((f) => f && f !== 'SNAPSHOTS.md');
      if (trackedInTag.length > 0) {
        await runGit(paths.root, ['checkout', safeTag, '--', ...trackedInTag]);
      }
    }

    return {
      restoredTag: safeTag,
      filePath: safeRelFile,
      backupTag: backup.tag,
    };
  });
}
