import { describe, expect, it } from 'vitest';

import { parseSafeXml } from '../../../src/parsers/xml.js';

describe('parseSafeXml', () => {
  it('parses namespaced XML with comments, CDATA, self-closing tags, and standard entities', () => {
    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!-- Leading comment -->',
      '<m:project xmlns:m="http://maven.apache.org/POM/4.0.0">',
      '  <m:name>Acme &amp; Co &lt;Core&gt; &#65;&#x42;</m:name>',
      '  <m:description><![CDATA[Literal <tag> & text]]></m:description>',
      '  <m:empty attr="1" />',
      '</m:project>',
    ].join('\n');

    const result = parseSafeXml(xml, 'pom.xml');
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }

    expect(result.root.localName).toBe('project');
    expect(result.root.prefix).toBe('m');
    expect(result.root.children.map((c) => c.localName)).toEqual(['name', 'description', 'empty']);
    expect(result.root.children[0]?.text).toBe('Acme & Co <Core> AB');
    expect(result.root.children[1]?.text).toBe('Literal <tag> & text');
    expect(result.root.children[2]?.children).toEqual([]);
  });

  it('rejects XXE, DOCTYPE, and ENTITY declarations immediately with XML_UNSAFE_CONSTRUCT', () => {
    const payloads = [
      '<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><project>&xxe;</project>',
      '<!DOCTYPE project SYSTEM "http://evil.example/dtd.dtd"><project/>',
      '<?xml version="1.0"?><!ENTITY x "boom"><project/>',
      '<!doctype lol [<!entity lol "ha">]><project/>',
    ];

    for (const payload of payloads) {
      const result = parseSafeXml(payload, 'pom.xml');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.diagnostic.code).toBe('XML_UNSAFE_CONSTRUCT');
        expect(result.diagnostic.source).toBe('pom.xml');
      }
    }
  });

  it('rejects malformed, mismatched, unclosed, and multi-root XML with MALFORMED_XML', () => {
    const bad = [
      '',
      '<project><name>open</project>',
      '<project><name>unclosed',
      '<project></other>',
      '<a/><b/>',
      '<project><!-- unclosed comment',
      '<project><![CDATA[unclosed',
      '<project><x>&unknown;</x></project>',
      '<project><x>1</x></project> trailing',
    ];

    for (const xml of bad) {
      const result = parseSafeXml(xml, 'pom.xml');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.diagnostic.code).toBe('MALFORMED_XML');
      }
    }
  });

  it('rejects malformed attributes, names, closing tags, PIs, XML declarations, comments, char refs, and control chars', () => {
    const malformedCases: ReadonlyArray<readonly [string, string]> = [
      // Unquoted attribute values
      ['unquoted numeric attr', '<project attr=1/>'],
      ['unquoted string attr', '<project attr=foo></project>'],
      // Missing attribute values
      ['boolean attr without value', '<project attr/>'],
      ['attr with equals and no value', '<project attr=/>'],
      ['attr with equals and space', '<project attr= />'],
      // Missing attribute names
      ['missing attr name with value', '<project ="1"/>'],
      ['missing attr name bare equals', '<project =/>'],
      // Duplicate attributes
      ['duplicate attr', '<project a="1" a="2"/>'],
      ['duplicate xmlns attr', '<project xmlns:m="a" xmlns:m="b"/>'],
      // Missing whitespace between attributes
      ['no space between attrs', '<project a="1"b="2"/>'],
      // Invalid attribute assignment syntax
      ['double equals', '<project a=="1"/>'],
      ['colon equals', '<project a:="1"/>'],
      ['missing equals', '<project a "1"/>'],
      // Unclosed / mismatched attribute quotes
      ['unclosed double quote', '<project a="1/>'],
      ['unclosed single quote', "<project a='1></project>"],
      // Invalid attribute value content
      ['literal lt in attr', '<project a="x<y"/>'],
      ['unknown entity in attr', '<project a="&bogus;"/>'],
      ['invalid char ref in attr', '<project a="&#0;"/>'],
      // Invalid attribute names
      ['attr starts with digit', '<project 1a="1"/>'],
      ['attr starts with hyphen', '<project -a="1"/>'],
      ['attr with two colons', '<project a:b:c="1"/>'],
      // Invalid element names and tag whitespace
      ['element starts with digit', '<1project/>'],
      ['element starts with hyphen', '<-project/>'],
      ['element starts with dot', '<.project/>'],
      ['element starts with colon', '<:project/>'],
      ['element ends with colon', '<project:/>'],
      ['element with two colons', '<a:b:c/>'],
      ['space after opening lt', '< project/>'],
      ['space inside self-closing slash', '<project / >'],
      ['char after self-closing slash', '<project /x>'],
      // Invalid closing-tag syntax
      ['space after closing slash', '<project></ project>'],
      ['attr on closing tag', '<project></project attr="1">'],
      ['self-closing end tag', '<project></project/>'],
      ['extra text in closing tag', '<project></project extra>'],
      ['invalid closing tag name', '<project></1bad>'],
      ['unclosed closing tag', '<project></project'],
      // Processing instructions in invalid positions / syntax
      ['empty PI', '<??><project/>'],
      ['space-only PI', '<? ?><project/>'],
      ['leading space in PI', '<? target data?><project/>'],
      ['colon in PI target', '<?a:b data?><project/>'],
      ['bare xml PI', '<?xml?><project/>'],
      ['uppercase XML decl', '<?XML version="1.0"?><project/>'],
      ['xml decl inside root', '<project><?xml version="1.0"?></project>'],
      ['xml decl after root', '<project/><?xml version="1.0"?>'],
      ['leading space before xml decl', ' <?xml version="1.0"?><project/>'],
      ['comment before xml decl', '<!-- c --><?xml version="1.0"?><project/>'],
      ['PI only document', '<?pi-only?>'],
      // Multiple XML declarations
      ['duplicate xml decl', '<?xml version="1.0"?><?xml version="1.0"?><project/>'],
      // Invalid XML declaration attributes
      ['unsupported xml version 1.1', '<?xml version="1.1"?><project/>'],
      ['unsupported xml version 1.9', '<?xml version="1.9"?><project/>'],
      ['unsupported xml version 2.0', '<?xml version="2.0"?><project/>'],
      ['xml decl missing version', '<?xml encoding="UTF-8"?><project/>'],
      ['xml decl unknown attr', '<?xml version="1.0" foo="bar"?><project/>'],
      ['xml decl invalid standalone', '<?xml version="1.0" standalone="maybe"?><project/>'],
      ['xml decl invalid encoding', '<?xml version="1.0" encoding="123"?><project/>'],
      [
        'xml decl reordered attrs',
        '<?xml version="1.0" standalone="yes" encoding="UTF-8"?><project/>',
      ],
      ['xml decl unquoted version', '<?xml version=1.0?><project/>'],
      ['xml decl missing space between attrs', '<?xml version="1.0"encoding="UTF-8"?><project/>'],
      // Invalid comments
      ['double hyphen inside comment', '<project><!-- bad -- comment --></project>'],
      ['trailing triple hyphen comment', '<project><!-- trailing dash ---></project>'],
      ['minimal malformed comment', '<project><!---></project>'],
      // Invalid XML character references
      ['char ref 0', '<project>&#0;</project>'],
      ['char ref x0', '<project>&#x0;</project>'],
      ['char ref 8', '<project>&#8;</project>'],
      ['char ref 11', '<project>&#11;</project>'],
      ['char ref 12', '<project>&#12;</project>'],
      ['char ref 31', '<project>&#31;</project>'],
      ['char ref surrogate D800', '<project>&#xD800;</project>'],
      ['char ref FFFE', '<project>&#xFFFE;</project>'],
      ['char ref FFFF', '<project>&#xFFFF;</project>'],
      ['char ref above 10FFFF', '<project>&#x110000;</project>'],
      ['empty decimal char ref', '<project>&#;</project>'],
      ['empty hex char ref', '<project>&#x;</project>'],
      // Invalid control / noncharacter code points
      ['control NUL', '<project>\u0000</project>'],
      ['control BEL', '<project>\u0007</project>'],
      ['control VT', '<project>\u000B</project>'],
      ['control FF', '<project>\u000C</project>'],
      ['control US', '<project>\u001F</project>'],
      ['noncharacter FFFE', '<project>\uFFFE</project>'],
      // Literal CDATA end delimiter in text
      ['literal cdata terminator', '<project>bad ]]> text</project>'],
    ];

    for (const [label, xml] of malformedCases) {
      const result = parseSafeXml(xml, 'pom.xml');
      expect(result.ok, `Expected MALFORMED_XML for: ${label}`).toBe(false);
      if (!result.ok) {
        expect(result.diagnostic.code, `Unexpected code for: ${label}`).toBe('MALFORMED_XML');
      }
    }

    const unsupportedDecls = [
      '<!ELEMENT project ANY><project/>',
      '<!ATTLIST project id CDATA #IMPLIED><project/>',
    ];
    for (const xml of unsupportedDecls) {
      const result = parseSafeXml(xml, 'pom.xml');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.diagnostic.code).toBe('XML_UNSAFE_CONSTRUCT');
      }
    }
  });

  it('accepts valid Maven XML with namespaces, multiple single/double-quoted attrs, entities, char refs, comments, CDATA, and PIs', () => {
    const xml = [
      '<?xml version="1.0" encoding="UTF-8" standalone="no"?>',
      '<?xml-stylesheet type="text/xsl" href="style.xsl"?>',
      '<!-- Valid Maven POM header -->',
      '<project xmlns="http://maven.apache.org/POM/4.0.0"',
      "         xmlns:xsi='http://www.w3.org/2001/XMLSchema-instance'",
      '         xsi:schemaLocation = "http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd">',
      '  <name a="1 > 0 &amp; ok" b=\'it&apos;s "fine"\'>A &amp; B &lt;C&gt; &quot;D&quot; &apos;E&apos; &#65;&#x42;&#x9;&#10;</name>',
      '  <description><![CDATA[Raw <xml> & ] not terminator]]></description>',
      '  <empty a=\'1\' b="2"/>',
      '</project>',
    ].join('\n');

    const result = parseSafeXml(xml, 'pom.xml');
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }

    expect(result.root.localName).toBe('project');
    expect(result.root.children.map((c) => c.localName)).toEqual(['name', 'description', 'empty']);
    expect(result.root.children[0]?.text).toBe('A & B <C> "D" \'E\' AB\t\n');
    expect(result.root.children[1]?.text).toBe('Raw <xml> & ] not terminator');
    expect(result.root.children[2]?.children).toEqual([]);
  });

  it('enforces maxDepth and maxElements limits with LIMIT_REACHED', () => {
    const deep = '<a>'.repeat(10) + '</a>'.repeat(10);
    const depthRes = parseSafeXml(deep, 'pom.xml', { maxDepth: 5 });
    expect(depthRes.ok).toBe(false);
    if (!depthRes.ok) {
      expect(depthRes.diagnostic.code).toBe('LIMIT_REACHED');
    }

    const wide = '<root>' + '<item/>'.repeat(12) + '</root>';
    const elemRes = parseSafeXml(wide, 'pom.xml', { maxElements: 5 });
    expect(elemRes.ok).toBe(false);
    if (!elemRes.ok) {
      expect(elemRes.diagnostic.code).toBe('LIMIT_REACHED');
    }
  });
});
