import { describe, expect, it } from 'vitest';

import {
  extractEnvironmentReferences,
  getEnvironmentSourceLanguage,
} from '../../../src/core/environment/index.js';

describe('getEnvironmentSourceLanguage', () => {
  it('maps supported JS/TS, PHP, and Java extensions case-insensitively', () => {
    expect(getEnvironmentSourceLanguage('a.js')).toBe('javascript');
    expect(getEnvironmentSourceLanguage('a.jsx')).toBe('javascript');
    expect(getEnvironmentSourceLanguage('a.mjs')).toBe('javascript');
    expect(getEnvironmentSourceLanguage('a.cjs')).toBe('javascript');
    expect(getEnvironmentSourceLanguage('a.ts')).toBe('typescript');
    expect(getEnvironmentSourceLanguage('a.tsx')).toBe('typescript');
    expect(getEnvironmentSourceLanguage('a.mts')).toBe('typescript');
    expect(getEnvironmentSourceLanguage('a.cts')).toBe('typescript');
    expect(getEnvironmentSourceLanguage('a.PHP')).toBe('php');
    expect(getEnvironmentSourceLanguage('App.java')).toBe('java');
    expect(getEnvironmentSourceLanguage('README.md')).toBeUndefined();
    expect(getEnvironmentSourceLanguage('script.py')).toBeUndefined();
  });
});

describe('extractEnvironmentReferences (JS/TS)', () => {
  it('extracts dot, single-quoted, double-quoted, and interpolated references with accurate line numbers while ignoring comments/strings/regex', () => {
    const source = [
      '// process.env.COMMENT_VAR',
      '/* process.env.BLOCK_VAR */',
      'const doc = "process.env.STRING_VAR";',
      'const re = /process\\.env\\.REGEX_VAR/g;',
      'const a = process.env.PORT;',
      'const b = process.env["API_KEY"];',
      "const c = process.env['DB_HOST'];",
      'const d = `${process.env.NESTED_VAR}`;',
      'const e = `plain process.env.TEMPLATE_TEXT`;',
      'const f = obj.process.env.NOT_GLOBAL;',
      'const g = process.env.toString();',
      'const h = process.env[dynKey];',
      'const i = process.env[`PREFIX_${name}`];',
      'const j = process.env["A" + "B"];',
    ].join('\n');

    const res = extractEnvironmentReferences(source, 'src/config.ts', 'typescript');
    expect(res.truncated).toBe(false);
    expect(res.references).toEqual([
      {
        name: 'PORT',
        file: 'src/config.ts',
        line: 5,
        language: 'typescript',
        pattern: 'js_process_env_dot',
      },
      {
        name: 'API_KEY',
        file: 'src/config.ts',
        line: 6,
        language: 'typescript',
        pattern: 'js_process_env_bracket',
      },
      {
        name: 'DB_HOST',
        file: 'src/config.ts',
        line: 7,
        language: 'typescript',
        pattern: 'js_process_env_bracket',
      },
      {
        name: 'NESTED_VAR',
        file: 'src/config.ts',
        line: 8,
        language: 'typescript',
        pattern: 'js_process_env_dot',
      },
    ]);
    expect(res.dynamicAccesses).toEqual([
      {
        file: 'src/config.ts',
        line: 12,
        language: 'typescript',
        pattern: 'js_process_env_dynamic',
      },
      {
        file: 'src/config.ts',
        line: 13,
        language: 'typescript',
        pattern: 'js_process_env_dynamic',
      },
      {
        file: 'src/config.ts',
        line: 14,
        language: 'typescript',
        pattern: 'js_process_env_dynamic',
      },
    ]);

    const serialized = JSON.stringify(res);
    expect(serialized).not.toContain('dynKey');
    expect(serialized).not.toContain('PREFIX_');
    expect(serialized).not.toContain('COMMENT_VAR');
    expect(serialized).not.toContain('REGEX_VAR');
  });

  it('supports optional chaining, avoids line-number drift after broken strings, and handles postfix ++ before division', () => {
    const source = [
      'const a = process?.env?.OPT_DOT;',
      "const b = process.env?.['OPT_BRACKET'];",
      'const c = process.env?.[optDyn];',
      'const broken = "unterminated',
      'const d = process.env.AFTER_BROKEN;',
      'const e = a++ / b; const f = process.env.AFTER_INC; const g = c / d;',
    ].join('\n');

    const res = extractEnvironmentReferences(source, 'src/edge.js', 'javascript');
    expect(res.references).toEqual([
      {
        name: 'OPT_DOT',
        file: 'src/edge.js',
        line: 1,
        language: 'javascript',
        pattern: 'js_process_env_dot',
      },
      {
        name: 'OPT_BRACKET',
        file: 'src/edge.js',
        line: 2,
        language: 'javascript',
        pattern: 'js_process_env_bracket',
      },
      {
        name: 'AFTER_BROKEN',
        file: 'src/edge.js',
        line: 5,
        language: 'javascript',
        pattern: 'js_process_env_dot',
      },
      {
        name: 'AFTER_INC',
        file: 'src/edge.js',
        line: 6,
        language: 'javascript',
        pattern: 'js_process_env_dot',
      },
    ]);
    expect(res.dynamicAccesses).toEqual([
      { file: 'src/edge.js', line: 3, language: 'javascript', pattern: 'js_process_env_dynamic' },
    ]);
  });
});

describe('extractEnvironmentReferences (PHP)', () => {
  it('extracts getenv, $_ENV, and $_SERVER static and dynamic accesses inside PHP tags only', () => {
    const source = [
      '<html>getenv("OUTSIDE_PHP")</html>',
      '<?php',
      '// getenv("LINE_COMMENT")',
      '# $_ENV["HASH_COMMENT"]',
      '/* $_SERVER["BLOCK_COMMENT"] */',
      '$doc = <<<EOT',
      'getenv("HEREDOC_VAR")',
      'EOT;',
      "$a = getenv('APP_ENV');",
      '$b = getenv("DB_PASS", true);',
      "$c = $_ENV['REDIS_URL'];",
      '$d = $_ENV["QUEUE_NAME"];',
      "$e = $_SERVER['HTTP_HOST'];",
      '$f = $_SERVER["SERVER_PORT"];',
      '$g = $helper->getenv("METHOD_CALL");',
      '$h = getenv($dynName);',
      '$i = getenv("PREFIX_$suffix");',
      '$j = $_ENV[$key];',
      '$k = $_SERVER[$key];',
      '?>',
      '<div>$_ENV["AFTER_CLOSE"]</div>',
    ].join('\n');

    const res = extractEnvironmentReferences(source, 'src/bootstrap.php', 'php');
    expect(res.references).toEqual([
      {
        name: 'APP_ENV',
        file: 'src/bootstrap.php',
        line: 9,
        language: 'php',
        pattern: 'php_getenv',
      },
      {
        name: 'DB_PASS',
        file: 'src/bootstrap.php',
        line: 10,
        language: 'php',
        pattern: 'php_getenv',
      },
      {
        name: 'REDIS_URL',
        file: 'src/bootstrap.php',
        line: 11,
        language: 'php',
        pattern: 'php_superglobal_env',
      },
      {
        name: 'QUEUE_NAME',
        file: 'src/bootstrap.php',
        line: 12,
        language: 'php',
        pattern: 'php_superglobal_env',
      },
      {
        name: 'HTTP_HOST',
        file: 'src/bootstrap.php',
        line: 13,
        language: 'php',
        pattern: 'php_superglobal_server',
      },
      {
        name: 'SERVER_PORT',
        file: 'src/bootstrap.php',
        line: 14,
        language: 'php',
        pattern: 'php_superglobal_server',
      },
    ]);
    expect(res.dynamicAccesses).toEqual([
      { file: 'src/bootstrap.php', line: 16, language: 'php', pattern: 'php_getenv_dynamic' },
      { file: 'src/bootstrap.php', line: 17, language: 'php', pattern: 'php_getenv_dynamic' },
      {
        file: 'src/bootstrap.php',
        line: 18,
        language: 'php',
        pattern: 'php_superglobal_env_dynamic',
      },
      {
        file: 'src/bootstrap.php',
        line: 19,
        language: 'php',
        pattern: 'php_superglobal_server_dynamic',
      },
    ]);
  });

  it('ignores heredoc body text starting with label, namespaced getenv calls, and function &getenv declarations', () => {
    const source = [
      '<?php',
      '$doc = <<<END',
      'END: docs mentioning getenv("HEREDOC_FAKE")',
      'getenv("STILL_IN_HEREDOC")',
      'END;',
      'function &getenv($name) {}',
      'My\\Namespace\\getenv("NS_FAKE");',
      '\\getenv("GLOBAL_REAL");',
      'return \\getenv("RETURN_GLOBAL");',
      'echo \\getenv("ECHO_GLOBAL");',
    ].join('\n');

    const res = extractEnvironmentReferences(source, 'src/ns.php', 'php');
    expect(res.references).toEqual([
      { name: 'GLOBAL_REAL', file: 'src/ns.php', line: 8, language: 'php', pattern: 'php_getenv' },
      {
        name: 'RETURN_GLOBAL',
        file: 'src/ns.php',
        line: 9,
        language: 'php',
        pattern: 'php_getenv',
      },
      { name: 'ECHO_GLOBAL', file: 'src/ns.php', line: 10, language: 'php', pattern: 'php_getenv' },
    ]);
    expect(res.dynamicAccesses).toEqual([]);
  });
});

describe('extractEnvironmentReferences (Java)', () => {
  it('extracts static, dynamic, and zero-arg System.getenv() while ignoring comments/strings/text blocks', () => {
    const source = [
      'class App {',
      '  // System.getenv("LINE_COMMENT")',
      '  /* System.getenv("BLOCK_COMMENT") */',
      '  String doc = "System.getenv(\\"STR_VAR\\")";',
      '  String block = """',
      '    System.getenv("TEXT_BLOCK_VAR")',
      '  """;',
      '  void run(String key) {',
      '    String a = System.getenv("JAVA_PORT");',
      '    String b = java.lang.System.getenv("DB_USER");',
      '    String c = custom.System.getenv("NOT_JAVA_SYSTEM");',
      '    String d = System.getenv(key);',
      '    var all = System.getenv();',
      '  }',
      '}',
    ].join('\n');

    const res = extractEnvironmentReferences(source, 'src/App.java', 'java');
    expect(res.references).toEqual([
      {
        name: 'JAVA_PORT',
        file: 'src/App.java',
        line: 9,
        language: 'java',
        pattern: 'java_system_getenv',
      },
      {
        name: 'DB_USER',
        file: 'src/App.java',
        line: 10,
        language: 'java',
        pattern: 'java_system_getenv',
      },
    ]);
    expect(res.dynamicAccesses).toEqual([
      { file: 'src/App.java', line: 12, language: 'java', pattern: 'java_system_getenv_dynamic' },
      { file: 'src/App.java', line: 13, language: 'java', pattern: 'java_system_getenv_map' },
    ]);
  });

  it('keeps accurate line numbers after broken string and char literals in Java', () => {
    const source = [
      'String s = "broken',
      "char c = 'x",
      'String v = System.getenv("AFTER_BROKEN");',
    ].join('\n');

    const res = extractEnvironmentReferences(source, 'src/Broken.java', 'java');
    expect(res.references).toEqual([
      {
        name: 'AFTER_BROKEN',
        file: 'src/Broken.java',
        line: 3,
        language: 'java',
        pattern: 'java_system_getenv',
      },
    ]);
  });

  it('enforces maxReferences limit deterministically', () => {
    const src = 'process.env.A; process.env.B; process.env.C; process.env.D;';
    const res = extractEnvironmentReferences(src, 'index.js', 'javascript', { maxReferences: 2 });
    expect(res.truncated).toBe(true);
    expect(res.references.map((r) => r.name)).toEqual(['A', 'B']);
    expect(res.diagnostics.some((d) => d.code === 'LIMIT_REACHED')).toBe(true);
  });
});
