import path from 'node:path';

import {
  defaultDiscoveryFs,
  isPathWithinRoot,
  readBoundedUtf8File,
  type DiscoveryFsAdapter,
} from '../core/discovery/index.js';

export interface GitRepositoryMetadata {
  readonly commit?: string;
  readonly branch?: string;
}

const PROJECT_NAME_PATTERN = /^(?![A-Za-z]:)(?!.*[/\\])(?!\.\.?$)(?!\s*$).+$/;
const FULL_SHA_PATTERN = /^[0-9a-fA-F]{40}$/;
const MAX_HEAD_BYTES = 4_096;
const MAX_REF_BYTES = 1_024;
const MAX_PACKED_REFS_BYTES = 262_144;
const MAX_BRANCH_LENGTH = 255;

function stripControlChars(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += value[i];
    }
  }
  return out;
}

/**
 * Derives a safe display name for `ScanReport.project.name` without ever
 * exposing absolute filesystem paths, drive prefixes, or path separators.
 */
export function deriveSafeProjectName(canonicalRootPath: string): string {
  const rawBase = path.basename(path.resolve(canonicalRootPath));
  const cleaned = stripControlChars(rawBase).replace(/[/\\]/g, '').trim().slice(0, 255);
  if (cleaned.length === 0 || !PROJECT_NAME_PATTERN.test(cleaned)) {
    return 'repository';
  }
  return cleaned;
}

function isValidBranchName(branch: string): boolean {
  if (branch.length === 0 || branch.length > MAX_BRANCH_LENGTH) {
    return false;
  }
  if (!/\S/.test(branch) || branch.includes('\0') || branch.includes('\\')) {
    return false;
  }
  if (stripControlChars(branch) !== branch) {
    return false;
  }
  if (branch.startsWith('/') || branch.endsWith('/') || branch.includes('//')) {
    return false;
  }
  return !branch.split('/').some((seg) => seg.length === 0 || seg === '.' || seg === '..');
}

function extractCommitFromPackedRefs(packedContent: string, refName: string): string | undefined {
  const lines = packedContent.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#') || line.startsWith('^')) {
      continue;
    }
    const spaceIndex = line.indexOf(' ');
    if (spaceIndex <= 0) {
      continue;
    }
    const sha = line.slice(0, spaceIndex);
    const ref = line.slice(spaceIndex + 1).trim();
    if (ref === refName && FULL_SHA_PATTERN.test(sha)) {
      return sha.toLowerCase();
    }
  }
  return undefined;
}

/**
 * Reads optional, best-effort Git branch and commit metadata directly from
 * `.git/` inside the canonical repository root using bounded read-only file
 * access. Never spawns subprocesses, never runs hooks, never follows symlinks,
 * and never throws.
 */
export async function readReadOnlyGitMetadata(
  canonicalRootPath: string,
  fs: DiscoveryFsAdapter = defaultDiscoveryFs,
): Promise<GitRepositoryMetadata> {
  try {
    const normalizedRoot = path.resolve(canonicalRootPath);
    const gitDir = path.join(normalizedRoot, '.git');
    if (!isPathWithinRoot(normalizedRoot, gitDir)) {
      return {};
    }

    let gitStats;
    try {
      gitStats = await fs.lstat(gitDir);
    } catch {
      return {};
    }

    // Refuse symlinked `.git` entries and gitdir pointer files (e.g. external worktrees).
    if (gitStats.isSymbolicLink() || !gitStats.isDirectory()) {
      return {};
    }

    const headPath = path.join(gitDir, 'HEAD');
    const headResult = await readBoundedUtf8File(fs, headPath, MAX_HEAD_BYTES, {
      verifyWithinRoot: normalizedRoot,
    });
    if (!headResult.ok) {
      return {};
    }

    const headContent = headResult.content.trim();
    if (FULL_SHA_PATTERN.test(headContent)) {
      return { commit: headContent.toLowerCase() };
    }

    const refPrefix = 'ref: refs/heads/';
    if (!headContent.startsWith(refPrefix)) {
      return {};
    }

    const branch = headContent.slice(refPrefix.length).trim();
    if (!isValidBranchName(branch)) {
      return {};
    }

    const fullRef = `refs/heads/${branch}`;
    const looseRefPath = path.join(gitDir, 'refs', 'heads', ...branch.split('/'));
    if (isPathWithinRoot(gitDir, looseRefPath)) {
      const looseResult = await readBoundedUtf8File(fs, looseRefPath, MAX_REF_BYTES, {
        verifyWithinRoot: normalizedRoot,
      });
      if (looseResult.ok) {
        const candidateSha = looseResult.content.trim();
        if (FULL_SHA_PATTERN.test(candidateSha)) {
          return { branch, commit: candidateSha.toLowerCase() };
        }
      }
    }

    const packedRefsPath = path.join(gitDir, 'packed-refs');
    const packedResult = await readBoundedUtf8File(fs, packedRefsPath, MAX_PACKED_REFS_BYTES, {
      verifyWithinRoot: normalizedRoot,
    });
    if (packedResult.ok) {
      const packedSha = extractCommitFromPackedRefs(packedResult.content, fullRef);
      if (packedSha !== undefined) {
        return { branch, commit: packedSha };
      }
    }

    return { branch };
  } catch {
    return {};
  }
}
