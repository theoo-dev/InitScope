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
