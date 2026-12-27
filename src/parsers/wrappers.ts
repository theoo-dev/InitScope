import { createNullProtoRecord, sanitizeInlineText } from './helpers.js';
import type { ParserDiagnostic, WrapperStatus } from './types.js';

export interface WrapperPropertiesParseResult {
  readonly status: WrapperStatus;
  readonly distributionUrl?: string;
  readonly distributionVersion?: string;
  readonly diagnostics: readonly ParserDiagnostic[];
}

const MAVEN_DIST_PATTERN = /apache-maven-(\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?)-(?:bin|src)\.zip$/i;
const GRADLE_DIST_PATTERN = /gradle-(\d+\.\d+(?:\.\d+)?(?:-[A-Za-z0-9.-]+)?)-(?:bin|all)\.zip$/i;

function unescapePropertyValue(value: string): string {
  return value.replace(/\\([:=\\])/g, '$1');
}

function redactUrlCredentials(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.username = '';
    parsed.password = '';
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString();
  } catch {
    const stripped = rawUrl
      .replace(/\/\/[^/\s]*@/g, '//')
      .replace(/^[^/\s:]+:[^/\s]*@/, '')
      .replace(/[?#].*$/, '');
    return sanitizeInlineText(stripped, 256);
  }
}

export function parseWrapperProperties(
  tool: 'maven' | 'gradle',
  content: string,
  sourcePath: string,
): WrapperPropertiesParseResult {
  const diagnostics: ParserDiagnostic[] = [];
  const props = createNullProtoRecord<string>();
  const normalized = content.startsWith('\uFEFF') ? content.slice(1) : content;
  const lines = normalized.split(/\r?\n/);

  let sawMalformed = false;
  for (let idx = 0; idx < lines.length; idx += 1) {
    const rawLine = lines[idx] ?? '';
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#') || trimmed.startsWith('!')) {
      continue;
    }

    const eqIndex = trimmed.indexOf('=');
    const colonIndex = trimmed.indexOf(':');
    let sepIndex = -1;
    if (eqIndex !== -1 && (colonIndex === -1 || eqIndex < colonIndex)) {
      sepIndex = eqIndex;
    } else if (colonIndex !== -1) {
      sepIndex = colonIndex;
    }

    if (sepIndex <= 0) {
      sawMalformed = true;
      diagnostics.push({
        code: 'MALFORMED_PROPERTIES',
        message: 'Malformed wrapper properties entry.',
        source: sourcePath,
        line: idx + 1,
      });
      continue;
    }

    const key = trimmed.slice(0, sepIndex).trim();
    const rawValue = trimmed.slice(sepIndex + 1).trim();
    props[key] = unescapePropertyValue(rawValue);
  }

  const rawUrl = Object.hasOwn(props, 'distributionUrl') ? props.distributionUrl : undefined;
  if (rawUrl === undefined || rawUrl.length === 0) {
    if (!sawMalformed) {
      diagnostics.push({
        code: 'MALFORMED_PROPERTIES',
        message: `Wrapper properties file is missing "distributionUrl".`,
        source: sourcePath,
      });
    }
    return { status: 'malformed_properties', diagnostics };
  }

  const sanitizedUrl = redactUrlCredentials(rawUrl);
  const pattern = tool === 'maven' ? MAVEN_DIST_PATTERN : GRADLE_DIST_PATTERN;
  const match = pattern.exec(sanitizedUrl);

  if (match?.[1] === undefined) {
    diagnostics.push({
      code: 'UNSUPPORTED_SYNTAX',
      message: `Unrecognized ${tool} wrapper distribution URL format.`,
      source: sourcePath,
    });
    return {
      status: 'unsupported_distribution',
      distributionUrl: sanitizedUrl,
      diagnostics,
    };
  }

  return {
    status: 'ok',
    distributionUrl: sanitizedUrl,
    distributionVersion: match[1],
    diagnostics,
  };
}
