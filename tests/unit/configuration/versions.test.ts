import { describe, expect, it } from 'vitest';

import {
  parseJavaConstraint,
  parseNodeConstraint,
  parsePhpConstraint,
  rangesIntersect,
} from '../../../src/core/configuration/index.js';

describe('configuration version constraint parsing and comparison', () => {
  it('supports Node.js SemVer ranges, wildcards, carets, tildes, hyphens, and unions', () => {
    const engine = parseNodeConstraint('^24.0.0 || ^26.0.0');
    const nvm24 = parseNodeConstraint('24.12.0');
    const nvm26 = parseNodeConstraint('v26');
    const nvm22 = parseNodeConstraint('22.14.0');

    expect(engine.supported).toBe(true);
    expect(nvm24.supported).toBe(true);
    expect(nvm26.supported).toBe(true);
    expect(nvm22.supported).toBe(true);

    if (engine.supported && nvm24.supported && nvm26.supported && nvm22.supported) {
      expect(rangesIntersect(engine.intervals, nvm24.intervals)).toBe(true);
      expect(rangesIntersect(engine.intervals, nvm26.intervals)).toBe(true);
      expect(rangesIntersect(engine.intervals, nvm22.intervals)).toBe(false);
    }

    const tilde = parseNodeConstraint('~20.11');
    const patchIn = parseNodeConstraint('20.11.5');
    const minorOut = parseNodeConstraint('20.12.0');
    expect(tilde.supported && patchIn.supported && minorOut.supported).toBe(true);
    if (tilde.supported && patchIn.supported && minorOut.supported) {
      expect(rangesIntersect(tilde.intervals, patchIn.intervals)).toBe(true);
      expect(rangesIntersect(tilde.intervals, minorOut.intervals)).toBe(false);
    }

    const hyphen = parseNodeConstraint('18 - 20');
    const v19 = parseNodeConstraint('19.3.1');
    const v21 = parseNodeConstraint('21.0.0');
    if (hyphen.supported && v19.supported && v21.supported) {
      expect(rangesIntersect(hyphen.intervals, v19.intervals)).toBe(true);
      expect(rangesIntersect(hyphen.intervals, v21.intervals)).toBe(false);
    }

    const caretZero = parseNodeConstraint('^0.10.2');
    const zIn = parseNodeConstraint('0.10.9');
    const zOut = parseNodeConstraint('0.11.0');
    if (caretZero.supported && zIn.supported && zOut.supported) {
      expect(rangesIntersect(caretZero.intervals, zIn.intervals)).toBe(true);
      expect(rangesIntersect(caretZero.intervals, zOut.intervals)).toBe(false);
    }

    const plus = parseNodeConstraint('20+');
    const v24 = parseNodeConstraint('24.0.0');
    const v18 = parseNodeConstraint('18.20.0');
    if (plus.supported && v24.supported && v18.supported) {
      expect(rangesIntersect(plus.intervals, v24.intervals)).toBe(true);
      expect(rangesIntersect(plus.intervals, v18.intervals)).toBe(false);
    }
  });

  it('rejects Node.js aliases, prereleases, and malformed syntax cleanly', () => {
    expect(parseNodeConstraint('lts/*').supported).toBe(false);
    expect(parseNodeConstraint('node').supported).toBe(false);
    expect(parseNodeConstraint('20.0.0-alpha.1').supported).toBe(false);
    expect(parseNodeConstraint('php-8.2').supported).toBe(false);
    expect(parseNodeConstraint('not-a-version').supported).toBe(false);
  });

  it('honors PHP Composer tilde semantics (~8.1 vs ~8.1.2), single-pipe unions, and rejects unsupported modifiers', () => {
    const tildeTwoSeg = parsePhpConstraint('~8.1');
    const php82 = parsePhpConstraint('8.2.10');
    const php90 = parsePhpConstraint('9.0.0');
    expect(tildeTwoSeg.supported && php82.supported && php90.supported).toBe(true);
    if (tildeTwoSeg.supported && php82.supported && php90.supported) {
      // Composer ~8.1 means >=8.1.0 <9.0.0
      expect(rangesIntersect(tildeTwoSeg.intervals, php82.intervals)).toBe(true);
      expect(rangesIntersect(tildeTwoSeg.intervals, php90.intervals)).toBe(false);
    }

    const tildeThreeSeg = parsePhpConstraint('~8.1.2');
    const php819 = parsePhpConstraint('8.1.9');
    if (tildeThreeSeg.supported && php819.supported && php82.supported) {
      // Composer ~8.1.2 means >=8.1.2 <8.2.0
      expect(rangesIntersect(tildeThreeSeg.intervals, php819.intervals)).toBe(true);
      expect(rangesIntersect(tildeThreeSeg.intervals, php82.intervals)).toBe(false);
    }

    const union = parsePhpConstraint('^8.1 | ^8.3');
    const php83 = parsePhpConstraint('php-8.3.4');
    const php74 = parsePhpConstraint('7.4.33');
    if (union.supported && php83.supported && php74.supported) {
      expect(rangesIntersect(union.intervals, php83.intervals)).toBe(true);
      expect(rangesIntersect(union.intervals, php74.intervals)).toBe(false);
    }

    const commaAnd = parsePhpConstraint('>=8.1, <8.3');
    const php84 = parsePhpConstraint('8.4.0');
    if (commaAnd.supported && php82.supported && php84.supported) {
      expect(rangesIntersect(commaAnd.intervals, php82.intervals)).toBe(true);
      expect(rangesIntersect(commaAnd.intervals, php84.intervals)).toBe(false);
    }

    expect(parsePhpConstraint('!=8.2.0').supported).toBe(false);
    expect(parsePhpConstraint('^8.2@dev').supported).toBe(false);
    expect(parsePhpConstraint('dev-main').supported).toBe(false);
  });

  it('normalizes Java versions including legacy 1.8, enums, and open-ended ranges', () => {
    const legacy = parseJavaConstraint('1.8');
    const enum8 = parseJavaConstraint('JavaVersion.VERSION_1_8');
    const java17 = parseJavaConstraint('17');
    const java17Plus = parseJavaConstraint('17+');
    const java21 = parseJavaConstraint('JavaVersion.VERSION_21');

    expect(
      legacy.supported &&
        enum8.supported &&
        java17.supported &&
        java17Plus.supported &&
        java21.supported,
    ).toBe(true);
    if (
      legacy.supported &&
      enum8.supported &&
      java17.supported &&
      java17Plus.supported &&
      java21.supported
    ) {
      expect(legacy.normalized).toBe('8');
      expect(enum8.normalized).toBe('8');
      expect(rangesIntersect(legacy.intervals, enum8.intervals)).toBe(true);
      expect(rangesIntersect(legacy.intervals, java17.intervals)).toBe(false);
      expect(rangesIntersect(java17Plus.intervals, java21.intervals)).toBe(true);
      expect(rangesIntersect(java17Plus.intervals, legacy.intervals)).toBe(false);
    }

    expect(parseJavaConstraint('${java.version}').supported).toBe(false);
    expect(parseJavaConstraint('17.0').supported).toBe(false);
    expect(parseJavaConstraint('1e1').supported).toBe(false);
  });
});
