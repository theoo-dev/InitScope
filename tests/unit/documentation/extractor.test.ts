import { describe, expect, it } from 'vitest';

import { extractDocumentationSignals } from '../../../src/core/documentation/index.js';

describe('extractDocumentationSignals', () => {
  it('extracts supported commands from shell-oriented code fences and unlabeled fences', () => {
    const markdown = [
      '# Setup',
      '',
      '```bash',
      '# install dependencies',
      '$ npm install',
      '$ npm run build',
      'npm test',
      'pnpm run lint',
      'pnpm typecheck',
      'yarn run format',
      'yarn verify',
      '```',
      '',
      '```powershell',
      'PS> .\\mvnw.cmd test',
      'PS C:\\repo> .\\gradlew.bat check',
      '```',
      '',
      '```cmd',
      'REM run composer script',
      'composer run-script test',
      'composer analyze',
      'composer install',
      '```',
      '',
      '```',
      'mvn verify',
      'This line is plain text and should be ignored',
      '```',
    ].join('\n');

    const result = extractDocumentationSignals(markdown, 'README.md');

    expect(result.hasUnclosedCodeFence).toBe(false);
    expect(result.commandsTruncated).toBe(false);
    expect(result.diagnostics).toEqual([]);
    expect(result.commands).toEqual([
      {
        family: 'node',
        runner: 'npm',
        kind: 'package_script',
        target: 'build',
        supported: true,
        file: 'README.md',
        line: 6,
        source: 'code_fence',
      },
      {
        family: 'node',
        runner: 'npm',
        kind: 'package_script',
        target: 'test',
        supported: true,
        file: 'README.md',
        line: 7,
        source: 'code_fence',
      },
      {
        family: 'node',
        runner: 'pnpm',
        kind: 'package_script',
        target: 'lint',
        supported: true,
        file: 'README.md',
        line: 8,
        source: 'code_fence',
      },
      {
        family: 'node',
        runner: 'pnpm',
        kind: 'package_script',
        target: 'typecheck',
        supported: true,
        file: 'README.md',
        line: 9,
        source: 'code_fence',
      },
      {
        family: 'node',
        runner: 'yarn',
        kind: 'package_script',
        target: 'format',
        supported: true,
        file: 'README.md',
        line: 10,
        source: 'code_fence',
      },
      {
        family: 'node',
        runner: 'yarn',
        kind: 'package_script',
        target: 'verify',
        supported: true,
        file: 'README.md',
        line: 11,
        source: 'code_fence',
      },
      {
        family: 'maven',
        runner: 'mvnw',
        kind: 'build_entry',
        target: 'mvnw.cmd',
        isWrapper: true,
        supported: true,
        file: 'README.md',
        line: 15,
        source: 'code_fence',
      },
      {
        family: 'gradle',
        runner: 'gradlew',
        kind: 'build_entry',
        target: 'gradlew.bat',
        isWrapper: true,
        supported: true,
        file: 'README.md',
        line: 16,
        source: 'code_fence',
      },
      {
        family: 'composer',
        runner: 'composer',
        kind: 'composer_script',
        target: 'test',
        supported: true,
        file: 'README.md',
        line: 21,
        source: 'code_fence',
      },
      {
        family: 'composer',
        runner: 'composer',
        kind: 'composer_script',
        target: 'analyze',
        supported: true,
        file: 'README.md',
        line: 22,
        source: 'code_fence',
      },
      {
        family: 'maven',
        runner: 'mvn',
        kind: 'build_entry',
        isWrapper: false,
        supported: true,
        file: 'README.md',
        line: 27,
        source: 'code_fence',
      },
    ]);
  });

  it('ignores non-shell code blocks, arbitrary prose, and deployment/unrelated commands', () => {
    const markdown = [
      '# Examples',
      '',
      'Run the server after reading this sentence about npm run fake.',
      '',
      '```ts',
      'npm run build',
      './gradlew test',
      '```',
      '',
      '```json',
      '{ "note": "composer custom-script" }',
      '```',
      '',
      '```yaml',
      'run: npm run deploy',
      '```',
      '',
      '```dockerfile',
      'RUN npm run build',
      '```',
      '',
      '```bash',
      'docker compose up -d',
      'kubectl apply -f k8s.yml',
      'terraform apply',
      'git clone https://example.com/repo.git',
      'rm -rf tmp',
      'npm --version',
      'mvn --help',
      'gradle -v',
      '```',
    ].join('\n');

    const result = extractDocumentationSignals(markdown, 'README.md');
    expect(result.commands).toEqual([]);
    expect(result.fileReferences).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('marks unclosed code fences conservatively without treating inner commands as supported', () => {
    const markdown = ['# Broken', '', '```bash', 'npm run missing-script', 'echo done'].join('\n');

    const result = extractDocumentationSignals(markdown, 'README.md');
    expect(result.hasUnclosedCodeFence).toBe(true);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.code).toBe('UNCLOSED_CODE_FENCE');
    expect(result.diagnostics[0]?.line).toBe(3);
    expect(result.commands).toEqual([
      {
        family: 'node',
        runner: 'npm',
        kind: 'package_script',
        target: 'missing-script',
        supported: false,
        uncertainReason: 'unclosed_code_fence',
        file: 'README.md',
        line: 4,
        source: 'code_fence',
      },
    ]);
  });

  it('extracts standalone inline commands while ignoring non-command inline code', () => {
    const markdown = [
      'Run `npm run build` or `composer check-style` locally.',
      'Use `./mvnw verify` or `./gradlew test`.',
      'Ignore `process.env.PORT`, `foo.bar()`, and `not-a-command`.',
      'Copy `.env.example` to `.env` before starting.',
    ].join('\n');

    const result = extractDocumentationSignals(markdown, 'README.md');
    expect(result.commands).toEqual([
      {
        family: 'node',
        runner: 'npm',
        kind: 'package_script',
        target: 'build',
        supported: true,
        file: 'README.md',
        line: 1,
        source: 'inline_code',
      },
      {
        family: 'composer',
        runner: 'composer',
        kind: 'composer_script',
        target: 'check-style',
        supported: true,
        file: 'README.md',
        line: 1,
        source: 'inline_code',
      },
      {
        family: 'maven',
        runner: 'mvnw',
        kind: 'build_entry',
        target: 'mvnw',
        isWrapper: true,
        supported: true,
        file: 'README.md',
        line: 2,
        source: 'inline_code',
      },
      {
        family: 'gradle',
        runner: 'gradlew',
        kind: 'build_entry',
        target: 'gradlew',
        isWrapper: true,
        supported: true,
        file: 'README.md',
        line: 2,
        source: 'inline_code',
      },
    ]);
    // `.env.example` is captured; actual `.env` is ignored.
    expect(result.fileReferences).toEqual([
      {
        referenceKind: 'inline_code',
        resolvedPath: '.env.example',
        file: 'README.md',
        line: 4,
      },
    ]);
  });

  it('marks shell chaining, variable expansion, placeholders, and workspace/path flags as unsupported', () => {
    const markdown = [
      '```bash',
      'npm run lint && npm run test',
      'npm run $SCRIPT_NAME',
      'npm run <script>',
      'npm run build -w apps/web',
      'pnpm --filter web build',
      'yarn workspace api test',
      'composer -d services/api test',
      'mvn -f services/api/pom.xml test',
      './gradlew -p services/jobs check',
      '```',
    ].join('\n');

    const result = extractDocumentationSignals(markdown, 'README.md');
    expect(result.commands.length).toBe(9);
    for (const cmd of result.commands) {
      expect(cmd.supported).toBe(false);
    }
    expect(result.commands.map((c) => c.uncertainReason)).toEqual([
      'unsupported_syntax',
      'variable_reference',
      'unsupported_syntax',
      'custom_workspace_or_path_flag',
      'custom_workspace_or_path_flag',
      'custom_workspace_or_path_flag',
      'custom_workspace_or_path_flag',
      'custom_workspace_or_path_flag',
      'custom_workspace_or_path_flag',
    ]);
  });

  it('handles Markdown links, images, external URLs, anchors, absolute paths, and traversal safely', () => {
    const markdown = [
      'See [setup](./.env.example), [root guide](../../docs/setup.md), and [external](https://example.com/a.md).',
      'See [mail](mailto:test@example.com), [anchor](#usage), and [abs](/etc/hosts).',
      'Image ![logo](./logo.png) and escaped inline `[not-a-link](./missing.md)`.',
      'Traversal [escape](../../../outside.md) and Windows [win](C:\\repo\\file.json).',
      'Env secret [env](./.env.local) and [prod](.env.production).',
    ].join('\n');

    const result = extractDocumentationSignals(markdown, 'apps/web/README.md');
    expect(result.fileReferences).toEqual([
      {
        referenceKind: 'markdown_link',
        resolvedPath: 'apps/web/.env.example',
        file: 'apps/web/README.md',
        line: 1,
      },
      {
        referenceKind: 'markdown_link',
        resolvedPath: 'docs/setup.md',
        file: 'apps/web/README.md',
        line: 1,
      },
    ]);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.code).toBe('INVALID_FILE_REFERENCE');
    expect(result.diagnostics[0]?.line).toBe(4);
  });

  it('enforces per-document command and file reference extraction limits', () => {
    const markdown = [
      '```bash',
      'npm run one',
      'npm run two',
      'npm run three',
      '```',
      'Files: `package.json`, `composer.json`, `pom.xml`.',
    ].join('\n');

    const result = extractDocumentationSignals(markdown, 'README.md', {
      maxCommands: 2,
      maxFileReferences: 1,
    });
    expect(result.commands).toHaveLength(2);
    expect(result.commandsTruncated).toBe(true);
    expect(result.fileReferences).toHaveLength(1);
    expect(result.fileReferencesTruncated).toBe(true);
  });

  it('handles case-sensitive short flags, attached path flags, separate value flags, and extra pnpm/yarn built-ins', () => {
    const markdown = [
      '```bash',
      'npm run build -f',
      'pnpm install -r',
      'pnpm add -w lodash',
      'pnpm r lodash',
      'pnpm c get registry',
      'pnpm restart',
      'pnpm install-test',
      'yarn restart',
      'yarn autoclean',
      'yarn ls',
      'mvn -P dev test',
      'mvn -s settings.xml verify',
      'mvn -ff test',
      'mvn -fae verify',
      'mvn -fn package',
      './gradlew test -P env=dev',
      './gradlew test -Penv=dev',
      './gradlew test --tests com.example.FooTest',
      'mvn -fservices/api/pom.xml test',
      './gradlew -pservices/jobs check',
      'pnpm -Fweb build',
      'composer -dservices/api test',
      '```',
    ].join('\n');

    const result = extractDocumentationSignals(markdown, 'README.md');
    expect(result.commands).toEqual([
      {
        family: 'node',
        runner: 'npm',
        kind: 'package_script',
        target: 'build',
        supported: true,
        file: 'README.md',
        line: 2,
        source: 'code_fence',
      },
      {
        family: 'maven',
        runner: 'mvn',
        kind: 'build_entry',
        isWrapper: false,
        supported: true,
        file: 'README.md',
        line: 12,
        source: 'code_fence',
      },
      {
        family: 'maven',
        runner: 'mvn',
        kind: 'build_entry',
        isWrapper: false,
        supported: true,
        file: 'README.md',
        line: 13,
        source: 'code_fence',
      },
      {
        family: 'maven',
        runner: 'mvn',
        kind: 'build_entry',
        isWrapper: false,
        supported: true,
        file: 'README.md',
        line: 14,
        source: 'code_fence',
      },
      {
        family: 'maven',
        runner: 'mvn',
        kind: 'build_entry',
        isWrapper: false,
        supported: true,
        file: 'README.md',
        line: 15,
        source: 'code_fence',
      },
      {
        family: 'maven',
        runner: 'mvn',
        kind: 'build_entry',
        isWrapper: false,
        supported: true,
        file: 'README.md',
        line: 16,
        source: 'code_fence',
      },
      {
        family: 'gradle',
        runner: 'gradlew',
        kind: 'build_entry',
        target: 'gradlew',
        isWrapper: true,
        supported: true,
        file: 'README.md',
        line: 17,
        source: 'code_fence',
      },
      {
        family: 'gradle',
        runner: 'gradlew',
        kind: 'build_entry',
        target: 'gradlew',
        isWrapper: true,
        supported: true,
        file: 'README.md',
        line: 18,
        source: 'code_fence',
      },
      {
        family: 'gradle',
        runner: 'gradlew',
        kind: 'build_entry',
        target: 'gradlew',
        isWrapper: true,
        supported: true,
        file: 'README.md',
        line: 19,
        source: 'code_fence',
      },
      {
        family: 'maven',
        runner: 'mvn',
        kind: 'build_entry',
        isWrapper: false,
        supported: false,
        uncertainReason: 'custom_workspace_or_path_flag',
        file: 'README.md',
        line: 20,
        source: 'code_fence',
      },
      {
        family: 'gradle',
        runner: 'gradlew',
        kind: 'build_entry',
        target: 'gradlew',
        isWrapper: true,
        supported: false,
        uncertainReason: 'custom_workspace_or_path_flag',
        file: 'README.md',
        line: 21,
        source: 'code_fence',
      },
      {
        family: 'node',
        runner: 'pnpm',
        kind: 'package_script',
        supported: false,
        uncertainReason: 'custom_workspace_or_path_flag',
        file: 'README.md',
        line: 22,
        source: 'code_fence',
      },
      {
        family: 'composer',
        runner: 'composer',
        kind: 'composer_script',
        supported: false,
        uncertainReason: 'custom_workspace_or_path_flag',
        file: 'README.md',
        line: 23,
        source: 'code_fence',
      },
    ]);
  });

  it('decodes percent-encoded relative Markdown links and rejects encoded traversal safely', () => {
    const markdown = [
      'See [guide](./docs/my%20guide.md) and [encoded-url](https%3a//example.com/config.json).',
      'Bad [escape](%2e%2e/%2e%2e/outside.md).',
    ].join('\n');

    const result = extractDocumentationSignals(markdown, 'README.md');
    expect(result.fileReferences).toEqual([
      {
        referenceKind: 'markdown_link',
        resolvedPath: 'docs/my guide.md',
        file: 'README.md',
        line: 1,
      },
    ]);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.code).toBe('INVALID_FILE_REFERENCE');
  });

  it('classifies Java runtime mention semantic roles conservatively', () => {
    const markdown = [
      'Requires Java 21 or newer.',
      'Requires JDK 17.',
      'Build with JDK 21.',
      'Requires compiler JDK 21.',
      'Compile with Java 21 or newer.',
      'Requires Java 21 toolchain.',
      'Runs on Java 17 or newer.',
      'Requires Java 17 runtime.',
      'Build with JDK 21 (runtime Java 17).',
      'Build with Java 21 at runtime.',
      'Requires Java 17. Build with JDK 21.',
      'This Maven project requires Java 21.',
      'Compile Java 17 bytecode with JDK 21.',
      'Build Java 17 applications with JDK 21.',
      'Maven Java 17 project.',
      'Gradle Java 17 library.',
      'Java 17 compiler target.',
      'Java 17 compiler source.',
      'Java 17 compiler release.',
      'Java 17 compiler level.',
    ].join('\n');

    const result = extractDocumentationSignals(markdown, 'README.md');
    expect(result.runtimeMentions).toEqual([
      { ecosystem: 'java', rawVersion: '>=21', role: 'unspecified', file: 'README.md', line: 1 },
      { ecosystem: 'java', rawVersion: '17', role: 'unspecified', file: 'README.md', line: 2 },
      { ecosystem: 'java', rawVersion: '21', role: 'build_jdk', file: 'README.md', line: 3 },
      { ecosystem: 'java', rawVersion: '21', role: 'build_jdk', file: 'README.md', line: 4 },
      { ecosystem: 'java', rawVersion: '>=21', role: 'build_jdk', file: 'README.md', line: 5 },
      { ecosystem: 'java', rawVersion: '21', role: 'build_jdk', file: 'README.md', line: 6 },
      { ecosystem: 'java', rawVersion: '>=17', role: 'runtime', file: 'README.md', line: 7 },
      { ecosystem: 'java', rawVersion: '17', role: 'runtime', file: 'README.md', line: 8 },
      { ecosystem: 'java', rawVersion: '21', role: 'build_jdk', file: 'README.md', line: 9 },
      { ecosystem: 'java', rawVersion: '17', role: 'runtime', file: 'README.md', line: 9 },
      { ecosystem: 'java', rawVersion: '21', role: 'unspecified', file: 'README.md', line: 10 },
      { ecosystem: 'java', rawVersion: '17', role: 'unspecified', file: 'README.md', line: 11 },
      { ecosystem: 'java', rawVersion: '21', role: 'build_jdk', file: 'README.md', line: 11 },
      { ecosystem: 'java', rawVersion: '21', role: 'unspecified', file: 'README.md', line: 12 },
      { ecosystem: 'java', rawVersion: '17', role: 'unspecified', file: 'README.md', line: 13 },
      { ecosystem: 'java', rawVersion: '21', role: 'unspecified', file: 'README.md', line: 13 },
      { ecosystem: 'java', rawVersion: '17', role: 'unspecified', file: 'README.md', line: 14 },
      { ecosystem: 'java', rawVersion: '21', role: 'unspecified', file: 'README.md', line: 14 },
      { ecosystem: 'java', rawVersion: '17', role: 'unspecified', file: 'README.md', line: 15 },
      { ecosystem: 'java', rawVersion: '17', role: 'unspecified', file: 'README.md', line: 16 },
      { ecosystem: 'java', rawVersion: '17', role: 'unspecified', file: 'README.md', line: 17 },
      { ecosystem: 'java', rawVersion: '17', role: 'unspecified', file: 'README.md', line: 18 },
      { ecosystem: 'java', rawVersion: '17', role: 'unspecified', file: 'README.md', line: 19 },
      { ecosystem: 'java', rawVersion: '17', role: 'unspecified', file: 'README.md', line: 20 },
    ]);
  });
});
