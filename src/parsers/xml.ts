import { lineNumberAtOffset } from './helpers.js';
import type { ParserDiagnostic } from './types.js';

export interface SafeXmlElement {
  readonly rawName: string;
  readonly localName: string;
  readonly prefix?: string;
  readonly text: string;
  readonly children: readonly SafeXmlElement[];
}

export interface SafeXmlParseOptions {
  readonly maxDepth?: number;
  readonly maxElements?: number;
}

export type SafeXmlParseResult =
  | { readonly ok: true; readonly root: SafeXmlElement }
  | { readonly ok: false; readonly diagnostic: ParserDiagnostic };

const DEFAULT_MAX_XML_DEPTH = 64;
const DEFAULT_MAX_XML_ELEMENTS = 10_000;

const UNSAFE_DECLARATION_PATTERN = /<!(?:DOCTYPE|ENTITY)\b/i;
const XML_NAME_PATTERN = /^[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?$/;

function fail(
  code: 'MALFORMED_XML' | 'XML_UNSAFE_CONSTRUCT' | 'LIMIT_REACHED',
  message: string,
  sourcePath: string,
  content: string,
  offset: number,
): SafeXmlParseResult {
  return {
    ok: false,
    diagnostic: {
      code,
      message,
      source: sourcePath,
      line: lineNumberAtOffset(content, offset),
    },
  };
}

function decodeStandardEntities(
  raw: string,
): { readonly ok: true; readonly value: string } | { readonly ok: false; readonly entity: string } {
  if (!raw.includes('&')) {
    return { ok: true, value: raw };
  }

  let out = '';
  let i = 0;
  while (i < raw.length) {
    const amp = raw.indexOf('&', i);
    if (amp === -1) {
      out += raw.slice(i);
      break;
    }

    out += raw.slice(i, amp);
    const semi = raw.indexOf(';', amp + 1);
    if (semi === -1) {
      return { ok: false, entity: raw.slice(amp, Math.min(amp + 16, raw.length)) };
    }

    const entity = raw.slice(amp + 1, semi);
    switch (entity) {
      case 'amp':
        out += '&';
        break;
      case 'lt':
        out += '<';
        break;
      case 'gt':
        out += '>';
        break;
      case 'quot':
        out += '"';
        break;
      case 'apos':
        out += "'";
        break;
      default: {
        if (/^#\d+$/.test(entity)) {
          const codePoint = Number.parseInt(entity.slice(1), 10);
          if (
            codePoint >= 0x09 &&
            codePoint <= 0x10ffff &&
            !(codePoint >= 0xd800 && codePoint <= 0xdfff)
          ) {
            out += String.fromCodePoint(codePoint);
            break;
          }
        } else if (/^#x[0-9a-fA-F]+$/.test(entity)) {
          const codePoint = Number.parseInt(entity.slice(2), 16);
          if (
            codePoint >= 0x09 &&
            codePoint <= 0x10ffff &&
            !(codePoint >= 0xd800 && codePoint <= 0xdfff)
          ) {
            out += String.fromCodePoint(codePoint);
            break;
          }
        }
        return { ok: false, entity: `&${entity};` };
      }
    }
    i = semi + 1;
  }

  return { ok: true, value: out };
}

function findTagEnd(content: string, start: number): number {
  let quote: '"' | "'" | undefined;
  for (let i = start; i < content.length; i += 1) {
    const ch = content[i];
    if (quote !== undefined) {
      if (ch === quote) {
        quote = undefined;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

function splitQualifiedName(rawName: string): {
  readonly prefix?: string;
  readonly localName: string;
} {
  const colon = rawName.indexOf(':');
  if (colon === -1) {
    return { localName: rawName };
  }
  return {
    prefix: rawName.slice(0, colon),
    localName: rawName.slice(colon + 1),
  };
}

interface MutableXmlNode {
  readonly rawName: string;
  readonly localName: string;
  readonly prefix?: string;
  text: string;
  readonly children: SafeXmlElement[];
}

function toXmlElement(node: MutableXmlNode): SafeXmlElement {
  return {
    rawName: node.rawName,
    localName: node.localName,
    ...(node.prefix !== undefined ? { prefix: node.prefix } : {}),
    text: node.text,
    children: node.children,
  };
}

/**
 * Conservative, iterative (non-recursive) XML parser with strict XXE protection.
 * Rejects `<!DOCTYPE` and `<!ENTITY` constructs immediately and never fetches external resources.
 */
export function parseSafeXml(
  content: string,
  sourcePath: string,
  options: SafeXmlParseOptions = {},
): SafeXmlParseResult {
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_XML_DEPTH;
  const maxElements = options.maxElements ?? DEFAULT_MAX_XML_ELEMENTS;

  const text = content.startsWith('\uFEFF') ? content.slice(1) : content;
  const unsafeMatch = UNSAFE_DECLARATION_PATTERN.exec(text);
  if (unsafeMatch !== null) {
    return fail(
      'XML_UNSAFE_CONSTRUCT',
      'XML DOCTYPE and ENTITY declarations are rejected for security.',
      sourcePath,
      text,
      unsafeMatch.index,
    );
  }

  const stack: MutableXmlNode[] = [];
  let root: SafeXmlElement | undefined;
  let elementCount = 0;
  let i = 0;

  while (i < text.length) {
    const lt = text.indexOf('<', i);
    if (lt === -1) {
      const trailing = text.slice(i);
      if (stack.length > 0) {
        const decoded = decodeStandardEntities(trailing);
        if (!decoded.ok) {
          return fail(
            'MALFORMED_XML',
            `Unsupported or malformed XML entity "${decoded.entity}".`,
            sourcePath,
            text,
            i,
          );
        }
        const current = stack[stack.length - 1];
        if (current !== undefined) {
          current.text += decoded.value;
        }
      } else if (trailing.trim().length > 0) {
        return fail(
          'MALFORMED_XML',
          'Unexpected non-whitespace text outside XML root.',
          sourcePath,
          text,
          i,
        );
      }
      break;
    }

    if (lt > i) {
      const between = text.slice(i, lt);
      if (stack.length > 0) {
        const decoded = decodeStandardEntities(between);
        if (!decoded.ok) {
          return fail(
            'MALFORMED_XML',
            `Unsupported or malformed XML entity "${decoded.entity}".`,
            sourcePath,
            text,
            i,
          );
        }
        const current = stack[stack.length - 1];
        if (current !== undefined) {
          current.text += decoded.value;
        }
      } else if (between.trim().length > 0) {
        return fail(
          'MALFORMED_XML',
          'Unexpected text before or after XML root element.',
          sourcePath,
          text,
          i,
        );
      }
    }

    // Comment <!-- ... -->
    if (text.startsWith('<!--', lt)) {
      const end = text.indexOf('-->', lt + 4);
      if (end === -1) {
        return fail('MALFORMED_XML', 'Unclosed XML comment.', sourcePath, text, lt);
      }
      i = end + 3;
      continue;
    }

    // CDATA <![CDATA[ ... ]]>
    if (text.startsWith('<![CDATA[', lt)) {
      if (stack.length === 0) {
        return fail(
          'MALFORMED_XML',
          'CDATA section is not allowed outside root element.',
          sourcePath,
          text,
          lt,
        );
      }
      const end = text.indexOf(']]>', lt + 9);
      if (end === -1) {
        return fail('MALFORMED_XML', 'Unclosed CDATA section.', sourcePath, text, lt);
      }
      const current = stack[stack.length - 1];
      if (current !== undefined) {
        current.text += text.slice(lt + 9, end);
      }
      i = end + 3;
      continue;
    }

    // Processing instruction <? ... ?>
    if (text.startsWith('<?', lt)) {
      const end = text.indexOf('?>', lt + 2);
      if (end === -1) {
        return fail('MALFORMED_XML', 'Unclosed XML processing instruction.', sourcePath, text, lt);
      }
      i = end + 2;
      continue;
    }

    // Closing tag </name>
    if (text.startsWith('</', lt)) {
      const end = findTagEnd(text, lt + 2);
      if (end === -1) {
        return fail('MALFORMED_XML', 'Unclosed XML closing tag.', sourcePath, text, lt);
      }
      const closeName = text.slice(lt + 2, end).trim();
      const openNode = stack.pop();
      if (openNode === undefined || openNode.rawName !== closeName) {
        return fail(
          'MALFORMED_XML',
          `Mismatched XML closing tag "</${closeName}>".`,
          sourcePath,
          text,
          lt,
        );
      }
      const element = toXmlElement(openNode);
      if (stack.length === 0) {
        root = element;
      } else {
        stack[stack.length - 1]?.children.push(element);
      }
      i = end + 1;
      continue;
    }

    // Unsupported <!...> construct
    if (text.startsWith('<!', lt)) {
      return fail(
        'XML_UNSAFE_CONSTRUCT',
        'Unsupported XML declaration construct rejected.',
        sourcePath,
        text,
        lt,
      );
    }

    // Opening or self-closing tag
    const end = findTagEnd(text, lt + 1);
    if (end === -1) {
      return fail('MALFORMED_XML', 'Unclosed XML opening tag.', sourcePath, text, lt);
    }

    let inner = text.slice(lt + 1, end).trim();
    const selfClosing = inner.endsWith('/');
    if (selfClosing) {
      inner = inner.slice(0, -1).trim();
    }

    const nameMatch = /^([^\s/>]+)/.exec(inner);
    const rawName = nameMatch?.[1];
    if (rawName === undefined || !XML_NAME_PATTERN.test(rawName)) {
      return fail('MALFORMED_XML', 'Invalid XML element name.', sourcePath, text, lt);
    }

    if (stack.length === 0 && root !== undefined) {
      return fail(
        'MALFORMED_XML',
        'Multiple XML root elements are not permitted.',
        sourcePath,
        text,
        lt,
      );
    }

    elementCount += 1;
    if (elementCount > maxElements) {
      return fail(
        'LIMIT_REACHED',
        `XML element count exceeded limit (${maxElements}).`,
        sourcePath,
        text,
        lt,
      );
    }

    const nextDepth = stack.length + 1;
    if (nextDepth > maxDepth) {
      return fail(
        'LIMIT_REACHED',
        `XML nesting depth exceeded limit (${maxDepth}).`,
        sourcePath,
        text,
        lt,
      );
    }

    const { prefix, localName } = splitQualifiedName(rawName);
    const node: MutableXmlNode = {
      rawName,
      localName,
      ...(prefix !== undefined ? { prefix } : {}),
      text: '',
      children: [],
    };

    if (selfClosing) {
      const element = toXmlElement(node);
      if (stack.length === 0) {
        root = element;
      } else {
        stack[stack.length - 1]?.children.push(element);
      }
    } else {
      stack.push(node);
    }

    i = end + 1;
  }

  if (stack.length > 0) {
    const unclosed = stack[stack.length - 1];
    return fail(
      'MALFORMED_XML',
      `Unclosed XML element "<${unclosed?.rawName ?? 'unknown'}>".`,
      sourcePath,
      text,
      text.length,
    );
  }

  if (root === undefined) {
    return fail(
      'MALFORMED_XML',
      'XML document does not contain a root element.',
      sourcePath,
      text,
      0,
    );
  }

  return { ok: true, root };
}
