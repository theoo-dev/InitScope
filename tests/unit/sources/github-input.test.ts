import { describe, expect, it } from 'vitest';

import {
  SourceAcquisitionError,
  parseGitHubRef,
  parseGitHubRepositoryInput,
} from '../../../src/sources/index.js';

describe('parseGitHubRepositoryInput', () => {
  it('accepts valid HTTPS GitHub URLs, .git suffix, trailing slash, and owner/repo shorthand', () => {
    expect(parseGitHubRepositoryInput('https://github.com/octocat/hello-world')).toEqual({
      owner: 'octocat',
      repo: 'hello-world',
      fullName: 'octocat/hello-world',
      repositoryUrl: 'https://github.com/octocat/hello-world',
    });

    expect(parseGitHubRepositoryInput('https://github.com/octocat/hello-world.git')).toEqual({
      owner: 'octocat',
      repo: 'hello-world',
      fullName: 'octocat/hello-world',
      repositoryUrl: 'https://github.com/octocat/hello-world',
    });

    expect(parseGitHubRepositoryInput('https://github.com/my-org/my.repo_v2/')).toEqual({
      owner: 'my-org',
      repo: 'my.repo_v2',
      fullName: 'my-org/my.repo_v2',
      repositoryUrl: 'https://github.com/my-org/my.repo_v2',
    });

    expect(parseGitHubRepositoryInput('  octocat/Hello-World  ')).toEqual({
      owner: 'octocat',
      repo: 'Hello-World',
      fullName: 'octocat/Hello-World',
      repositoryUrl: 'https://github.com/octocat/Hello-World',
    });
  });

  it('rejects unsupported hosts, non-HTTPS schemes, credentials, ports, queries, and subpaths', () => {
    const invalidInputs = [
      '',
      '   ',
      'octocat/hello\nworld',
      'octocat/hello world',
      'http://github.com/octocat/hello-world',
      'ssh://git@github.com/octocat/hello-world.git',
      'git://github.com/octocat/hello-world.git',
      'git@github.com:octocat/hello-world.git',
      'file:///tmp/repo',
      'https://gitlab.com/octocat/hello-world',
      'https://bitbucket.org/octocat/hello-world',
      'https://api.github.com/repos/octocat/hello-world',
      'https://codeload.github.com/octocat/hello-world/tar.gz/main',
      'https://user:pass@github.com/octocat/hello-world',
      'https://github.com:444/octocat/hello-world',
      'https://github.com/octocat/hello-world?tab=readme',
      'https://github.com/octocat/hello-world#readme',
      'https://github.com/octocat/hello-world/pull/42',
      'https://github.com/octocat/hello-world/issues/7',
      'https://github.com/octocat/hello-world/releases/download/v1.0.0/app.zip',
      'https://github.com/octocat/hello-world/tree/main',
      'https://github.com/octocat/hello-world/archive/refs/heads/main.tar.gz',
      'https://github.com/octocat/hello%2fworld',
      'https://github.com/issues/../octocat/hello-world',
      'https://github.com/./octocat/hello-world',
      'https://github.com/octocat/..',
      'https://github.com/octocat/hello.git.git',
      'octocat/hello.git',
      'octocat',
      'octocat/a/b',
      '-bad/repo',
      'bad-/repo',
      'bad--owner/repo',
      'octocat/.',
      'octocat/..',
      'octocat/bad*name',
      'https://not-a-url',
    ];

    for (const input of invalidInputs) {
      expect(
        () => parseGitHubRepositoryInput(input),
        `expected reject: ${JSON.stringify(input)}`,
      ).toThrow(SourceAcquisitionError);
    }
  });
});

describe('parseGitHubRef', () => {
  it('accepts valid branch, tag, and commit references', () => {
    expect(parseGitHubRef('main')).toBe('main');
    expect(parseGitHubRef('feature/phase-14')).toBe('feature/phase-14');
    expect(parseGitHubRef('v1.2.3-alpha.1')).toBe('v1.2.3-alpha.1');
    expect(parseGitHubRef('a'.repeat(40))).toBe('a'.repeat(40));
  });

  it('rejects empty, multiline, traversal, or invalid git reference strings', () => {
    const invalidRefs = [
      '',
      '   ',
      'main\ndevelop',
      'has space',
      '../main',
      'refs//heads/main',
      '/main',
      'main/',
      '-main',
      '.hidden',
      'main.lock',
      'main@{1}',
      'bad?ref',
      'bad*ref',
      'bad:ref',
      'a'.repeat(256),
    ];

    for (const ref of invalidRefs) {
      expect(() => parseGitHubRef(ref), `expected reject: ${JSON.stringify(ref)}`).toThrow(
        SourceAcquisitionError,
      );
    }
  });
});
