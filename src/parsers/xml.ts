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
const XML_NCNAME_PATTERN = /^[A-Za-z_\p{L}][A-Za-z0-9_.\-\p{L}\p{N}]*$/u;
const XML_QNAME_PATTERN =
  /^[A-Za-z_\p{L}][A-Za-z0-9_.\-\p{L}\p{N}]*(?::[A-Za-z_\p{L}][A-Za-z0-9_.\-\p{L}\p{N}]*)?$/u;
const XML_VERSION_PATTERN = /^1\.[0-9]+$/;
const XML_ENCODING_PATTERN = /^[A-Za-z][A-Za-z0-9._-]*$/;

type XmlFailure = { readonly ok: false; readonly diagnostic: ParserDiagnostic };

function fail(
  code: 'MALFORMED_XML' | 'XML_UNSAFE_CONSTRUCT' | 'LIMIT_REACHED',
  message: string,
  sourcePath: string,
  content: string,
  offset: number,
): XmlFailure {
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

function isValidXmlCodePoint(cp: number): boolean {
  return (
    cp === 0x09 ||
    cp === 0x0a ||
    cp === 0x0d ||
    (cp >= 0x20 && cp <= 0xd7ff) ||
    (cp >= 0xe000 && cp <= 0xfffd) ||
    (cp >= 0x10000 && cp <= 0x10ffff)
  );
}

function isXmlWhitespaceChar(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';
}

function skipXmlWhitespace(text: string, start: number, limit = text.length): number {
  let pos = start;
  while (pos < limit && isXmlWhitespaceChar(text[pos])) {
    pos += 1;
  }
  return pos;
}

function isOnlyXmlWhitespace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    if (!isXmlWhitespaceChar(value[i])) {
      return false;
    }
  }
  return true;
}

function findInvalidXmlCharOffset(text: string): number {
  let pos = 0;
  while (pos < text.length) {
    const cp = text.codePointAt(pos);
    if (cp === undefined || !isValidXmlCodePoint(cp)) {
      return pos;
    }
    pos += cp > 0xffff ? 2 : 1;
  }
  return -1;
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
        let codePoint: number | undefined;
        if (/^#\d+$/.test(entity)) {
          codePoint = Number.parseInt(entity.slice(1), 10);
        } else if (/^#x[0-9a-fA-F]+$/.test(entity)) {
          codePoint = Number.parseInt(entity.slice(2), 16);
        }
        if (codePoint !== undefined && isValidXmlCodePoint(codePoint)) {
          out += String.fromCodePoint(codePoint);
          break;
        }
        return { ok: false, entity: `&${entity};` };
      }
    }
    i = semi + 1;
  }

  return { ok: true, value: out };
}

function readXmlDeclPseudoAttr(
  text: string,
  start: number,
  end: number,
  expectedName: 'version' | 'encoding' | 'standalone',
):
  { readonly ok: true; readonly value: string; readonly nextPos: number } | { readonly ok: false } {
  if (!text.startsWith(expectedName, start)) {
    return { ok: false };
  }
  let pos = skipXmlWhitespace(text, start + expectedName.length, end);
  if (pos >= end || text[pos] !== '=') {
    return { ok: false };
  }
  pos = skipXmlWhitespace(text, pos + 1, end);
  const quote = text[pos];
  if (quote !== '"' && quote !== "'") {
    return { ok: false };
  }
  const valueStart = pos + 1;
  const valueEnd = text.indexOf(quote, valueStart);
  if (valueEnd === -1 || valueEnd >= end) {
    return { ok: false };
  }
  return {
    ok: true,
    value: text.slice(valueStart, valueEnd),
    nextPos: valueEnd + 1,
  };
}

function parseXmlDeclaration(
  text: string,
  afterTarget: number,
  end: number,
  sourcePath: string,
): { readonly ok: true; readonly nextOffset: number } | XmlFailure {
  let pos = skipXmlWhitespace(text, afterTarget, end);
  const versionAttr = readXmlDeclPseudoAttr(text, pos, end, 'version');
  if (!versionAttr.ok || !XML_VERSION_PATTERN.test(versionAttr.value)) {
    return fail(
      'MALFORMED_XML',
      'XML declaration must start with a valid version attribute (e.g. version="1.0").',
      sourcePath,
      text,
      0,
    );
  }
  pos = versionAttr.nextPos;

  let wsStart = pos;
  pos = skipXmlWhitespace(text, pos, end);
  let hadWhitespace = pos > wsStart;
  if (pos === end) {
    return { ok: true, nextOffset: end + 2 };
  }
  if (!hadWhitespace) {
    return fail(
      'MALFORMED_XML',
      'Missing whitespace between XML declaration attributes.',
      sourcePath,
      text,
      pos,
    );
  }

  if (text.startsWith('encoding', pos)) {
    const encodingAttr = readXmlDeclPseudoAttr(text, pos, end, 'encoding');
    if (!encodingAttr.ok || !XML_ENCODING_PATTERN.test(encodingAttr.value)) {
      return fail(
        'MALFORMED_XML',
        'Invalid encoding attribute in XML declaration.',
        sourcePath,
        text,
        pos,
      );
    }
    pos = encodingAttr.nextPos;
    wsStart = pos;
    pos = skipXmlWhitespace(text, pos, end);
    hadWhitespace = pos > wsStart;
    if (pos === end) {
      return { ok: true, nextOffset: end + 2 };
    }
    if (!hadWhitespace) {
      return fail(
        'MALFORMED_XML',
        'Missing whitespace between XML declaration attributes.',
        sourcePath,
        text,
        pos,
      );
    }
  }

  if (text.startsWith('standalone', pos)) {
    const standaloneAttr = readXmlDeclPseudoAttr(text, pos, end, 'standalone');
    if (!standaloneAttr.ok || (standaloneAttr.value !== 'yes' && standaloneAttr.value !== 'no')) {
      return fail(
        'MALFORMED_XML',
        'Invalid standalone attribute in XML declaration.',
        sourcePath,
        text,
        pos,
      );
    }
    pos = skipXmlWhitespace(text, standaloneAttr.nextPos, end);
    if (pos === end) {
      return { ok: true, nextOffset: end + 2 };
    }
  }

  return fail(
    'MALFORMED_XML',
    'Invalid or unexpected content in XML declaration.',
    sourcePath,
    text,
    pos,
  );
}

function parseProcessingInstruction(
  text: string,
  lt: number,
  sourcePath: string,
): { readonly ok: true; readonly nextOffset: number } | XmlFailure {
  const end = text.indexOf('?>', lt + 2);
  if (end === -1) {
    return fail('MALFORMED_XML', 'Unclosed XML processing instruction.', sourcePath, text, lt);
  }
  let pos = lt + 2;
  if (pos >= end || isXmlWhitespaceChar(text[pos])) {
    return fail(
      'MALFORMED_XML',
      'XML processing instruction must begin with a valid target name.',
      sourcePath,
      text,
      lt,
    );
  }
  while (pos < end && !isXmlWhitespaceChar(text[pos])) {
    pos += 1;
  }
  const target = text.slice(lt + 2, pos);
  if (!XML_NCNAME_PATTERN.test(target)) {
    return fail(
      'MALFORMED_XML',
      `Invalid XML processing instruction target "${target}".`,
      sourcePath,
      text,
      lt,
    );
  }

  if (target.toLowerCase() === 'xml') {
    if (lt === 0 && target === 'xml' && pos < end && isXmlWhitespaceChar(text[pos])) {
      return parseXmlDeclaration(text, pos, end, sourcePath);
    }
    return fail(
      'MALFORMED_XML',
      'XML declaration is only permitted once at the very start of the document with lowercase "xml".',
      sourcePath,
      text,
      lt,
    );
  }

  return { ok: true, nextOffset: end + 2 };
}

function parseComment(
  text: string,
  lt: number,
  sourcePath: string,
): { readonly ok: true; readonly nextOffset: number } | XmlFailure {
  const end = text.indexOf('-->', lt + 4);
  if (end === -1) {
    return fail('MALFORMED_XML', 'Unclosed XML comment.', sourcePath, text, lt);
  }
  const body = text.slice(lt + 4, end);
  if (body.includes('--') || body.endsWith('-')) {
    return fail(
      'MALFORMED_XML',
      'XML comments must not contain "--" or end with "-".',
      sourcePath,
      text,
      lt,
    );
  }
  return { ok: true, nextOffset: end + 3 };
}

function parseOpeningTag(
  text: string,
  lt: number,
  sourcePath: string,
):
  | {
      readonly ok: true;
      readonly rawName: string;
      readonly selfClosing: boolean;
      readonly nextOffset: number;
    }
  | XmlFailure {
  let pos = lt + 1;
  if (pos >= text.length || isXmlWhitespaceChar(text[pos])) {
    return fail('MALFORMED_XML', 'Invalid XML element name.', sourcePath, text, lt);
  }

  while (
    pos < text.length &&
    !isXmlWhitespaceChar(text[pos]) &&
    text[pos] !== '/' &&
    text[pos] !== '>'
  ) {
    pos += 1;
  }
  const rawName = text.slice(lt + 1, pos);
  if (!XML_QNAME_PATTERN.test(rawName)) {
    return fail('MALFORMED_XML', 'Invalid XML element name.', sourcePath, text, lt);
  }

  const seenAttributes = new Set<string>();
  while (pos < text.length) {
    const wsStart = pos;
    pos = skipXmlWhitespace(text, pos);
    const hadWhitespace = pos > wsStart;

    if (pos >= text.length) {
      return fail('MALFORMED_XML', 'Unclosed XML opening tag.', sourcePath, text, lt);
    }

    const ch = text[pos];
    if (ch === '>') {
      return { ok: true, rawName, selfClosing: false, nextOffset: pos + 1 };
    }
    if (ch === '/') {
      if (text[pos + 1] !== '>') {
        return fail('MALFORMED_XML', 'Invalid self-closing XML tag syntax.', sourcePath, text, pos);
      }
      return { ok: true, rawName, selfClosing: true, nextOffset: pos + 2 };
    }

    if (!hadWhitespace) {
      return fail(
        'MALFORMED_XML',
        'Missing whitespace before XML attribute name.',
        sourcePath,
        text,
        pos,
      );
    }

    const attrStart = pos;
    while (pos < text.length) {
      const aCh = text[pos];
      if (
        isXmlWhitespaceChar(aCh) ||
        aCh === '=' ||
        aCh === '/' ||
        aCh === '>' ||
        aCh === "'" ||
        aCh === '"' ||
        aCh === '<'
      ) {
        break;
      }
      pos += 1;
    }

    const attrName = text.slice(attrStart, pos);
    if (!XML_QNAME_PATTERN.test(attrName)) {
      return fail('MALFORMED_XML', 'Invalid XML attribute name.', sourcePath, text, attrStart);
    }
    if (seenAttributes.has(attrName)) {
      return fail(
        'MALFORMED_XML',
        `Duplicate XML attribute "${attrName}".`,
        sourcePath,
        text,
        attrStart,
      );
    }
    seenAttributes.add(attrName);

    pos = skipXmlWhitespace(text, pos);
    if (pos >= text.length || text[pos] !== '=') {
      return fail(
        'MALFORMED_XML',
        `Expected "=" after XML attribute "${attrName}".`,
        sourcePath,
        text,
        pos,
      );
    }

    pos = skipXmlWhitespace(text, pos + 1);
    const quote = text[pos];
    if (quote !== '"' && quote !== "'") {
      return fail(
        'MALFORMED_XML',
        `XML attribute "${attrName}" value must be enclosed in quotes.`,
        sourcePath,
        text,
        pos,
      );
    }

    const valueStart = pos + 1;
    pos = valueStart;
    while (pos < text.length && text[pos] !== quote) {
      if (text[pos] === '<') {
        return fail(
          'MALFORMED_XML',
          `Unescaped "<" is not permitted inside XML attribute "${attrName}".`,
          sourcePath,
          text,
          pos,
        );
      }
      pos += 1;
    }
    if (pos >= text.length) {
      return fail(
        'MALFORMED_XML',
        `Unclosed quote for XML attribute "${attrName}".`,
        sourcePath,
        text,
        valueStart - 1,
      );
    }

    const decoded = decodeStandardEntities(text.slice(valueStart, pos));
    if (!decoded.ok) {
      return fail(
        'MALFORMED_XML',
        `Unsupported or malformed XML entity "${decoded.entity}" in attribute "${attrName}".`,
        sourcePath,
        text,
        valueStart,
      );
    }

    pos += 1;
  }

  return fail('MALFORMED_XML', 'Unclosed XML opening tag.', sourcePath, text, lt);
}

function parseClosingTag(
  text: string,
  lt: number,
  sourcePath: string,
): { readonly ok: true; readonly closeName: string; readonly nextOffset: number } | XmlFailure {
  let pos = lt + 2;
  if (pos >= text.length || isXmlWhitespaceChar(text[pos])) {
    return fail('MALFORMED_XML', 'Invalid XML closing tag name.', sourcePath, text, lt);
  }
  while (pos < text.length && !isXmlWhitespaceChar(text[pos]) && text[pos] !== '>') {
    pos += 1;
  }
  const closeName = text.slice(lt + 2, pos);
  if (!XML_QNAME_PATTERN.test(closeName)) {
    return fail('MALFORMED_XML', 'Invalid XML closing tag name.', sourcePath, text, lt);
  }
  pos = skipXmlWhitespace(text, pos);
  if (pos >= text.length || text[pos] !== '>') {
    return fail('MALFORMED_XML', 'Invalid or unclosed XML closing tag.', sourcePath, text, lt);
  }
  return { ok: true, closeName, nextOffset: pos + 1 };
}

function appendCharacterData(
  chunk: string,
  stack: readonly MutableXmlNode[],
  sourcePath: string,
  text: string,
  offset: number,
): XmlFailure | undefined {
  if (stack.length > 0) {
    const cdataEndIdx = chunk.indexOf(']]>');
    if (cdataEndIdx !== -1) {
      return fail(
        'MALFORMED_XML',
        'Literal "]]>" is not permitted in XML character data.',
        sourcePath,
        text,
        offset + cdataEndIdx,
      );
    }
    const decoded = decodeStandardEntities(chunk);
    if (!decoded.ok) {
      return fail(
        'MALFORMED_XML',
        `Unsupported or malformed XML entity "${decoded.entity}".`,
        sourcePath,
        text,
        offset,
      );
    }
    const current = stack[stack.length - 1];
    if (current !== undefined) {
      current.text += decoded.value;
    }
    return undefined;
  }

  if (!isOnlyXmlWhitespace(chunk)) {
    return fail(
      'MALFORMED_XML',
      'Unexpected non-whitespace text outside XML root element.',
      sourcePath,
      text,
      offset,
    );
  }
  return undefined;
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
 * Conservative, iterative (non-recursive) XML 1.0 parser with strict well-formedness and XXE checks.
 * Rejects `<!DOCTYPE`, `<!ENTITY`, and other `<!` declaration constructs immediately and never fetches external resources.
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

  const invalidCharOffset = findInvalidXmlCharOffset(text);
  if (invalidCharOffset !== -1) {
    return fail(
      'MALFORMED_XML',
      'Invalid XML character encountered.',
      sourcePath,
      text,
      invalidCharOffset,
    );
  }

  const stack: MutableXmlNode[] = [];
  let root: SafeXmlElement | undefined;
  let elementCount = 0;
  let i = 0;

  while (i < text.length) {
    const lt = text.indexOf('<', i);
    if (lt === -1) {
      const charErr = appendCharacterData(text.slice(i), stack, sourcePath, text, i);
      if (charErr !== undefined) {
        return charErr;
      }
      break;
    }

    if (lt > i) {
      const charErr = appendCharacterData(text.slice(i, lt), stack, sourcePath, text, i);
      if (charErr !== undefined) {
        return charErr;
      }
    }

    // Comment <!-- ... -->
    if (text.startsWith('<!--', lt)) {
      const comment = parseComment(text, lt, sourcePath);
      if (!comment.ok) {
        return comment;
      }
      i = comment.nextOffset;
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

    // Processing instruction <? ... ?> or XML declaration <?xml ...?>
    if (text.startsWith('<?', lt)) {
      const pi = parseProcessingInstruction(text, lt, sourcePath);
      if (!pi.ok) {
        return pi;
      }
      i = pi.nextOffset;
      continue;
    }

    // Closing tag </name>
    if (text.startsWith('</', lt)) {
      const closeTag = parseClosingTag(text, lt, sourcePath);
      if (!closeTag.ok) {
        return closeTag;
      }
      const openNode = stack.pop();
      if (openNode === undefined || openNode.rawName !== closeTag.closeName) {
        return fail(
          'MALFORMED_XML',
          `Mismatched XML closing tag "</${closeTag.closeName}>".`,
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
      i = closeTag.nextOffset;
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
    const openTag = parseOpeningTag(text, lt, sourcePath);
    if (!openTag.ok) {
      return openTag;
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

    const { prefix, localName } = splitQualifiedName(openTag.rawName);
    const node: MutableXmlNode = {
      rawName: openTag.rawName,
      localName,
      ...(prefix !== undefined ? { prefix } : {}),
      text: '',
      children: [],
    };

    if (openTag.selfClosing) {
      const element = toXmlElement(node);
      if (stack.length === 0) {
        root = element;
      } else {
        stack[stack.length - 1]?.children.push(element);
      }
    } else {
      stack.push(node);
    }

    i = openTag.nextOffset;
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
