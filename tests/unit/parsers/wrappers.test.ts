import { describe, expect, it } from 'vitest';

import { parseWrapperProperties } from '../../../src/parsers/wrappers.js';

describe('parseWrapperProperties', () => {
  it('extracts Maven distribution version and strips embedded URL credentials', () => {
    const props = [
      '# Maven Wrapper',
      'distributionUrl=https://user:secret@repo.maven.apache.org/maven2/org/apache/maven/apache-maven/3.9.9/apache-maven-3.9.9-bin.zip',
    ].join('\n');

    const result = parseWrapperProperties('maven', props, '.mvn/wrapper/maven-wrapper.properties');
    expect(result.status).toBe('ok');
    expect(result.distributionVersion).toBe('3.9.9');
    expect(result.distributionUrl).not.toContain('secret');
    expect(result.diagnostics).toEqual([]);
  });

  it('unescapes Gradle distributionUrl and extracts Gradle version', () => {
    const props =
      'distributionUrl=https\\://services.gradle.org/distributions/gradle-8.10.2-bin.zip\n';

    const result = parseWrapperProperties(
      'gradle',
      props,
      'gradle/wrapper/gradle-wrapper.properties',
    );
    expect(result.status).toBe('ok');
    expect(result.distributionUrl).toBe(
      'https://services.gradle.org/distributions/gradle-8.10.2-bin.zip',
    );
    expect(result.distributionVersion).toBe('8.10.2');
  });

  it('reports malformed properties and unsupported distribution URLs safely', () => {
    const malformed = parseWrapperProperties(
      'maven',
      'not a valid property line\n',
      '.mvn/wrapper/maven-wrapper.properties',
    );
    expect(malformed.status).toBe('malformed_properties');
    expect(malformed.diagnostics.some((d) => d.code === 'MALFORMED_PROPERTIES')).toBe(true);

    const unsupported = parseWrapperProperties(
      'gradle',
      'distributionUrl=https://mirror.example/custom-dist.zip\n',
      'gradle/wrapper/gradle-wrapper.properties',
    );
    expect(unsupported.status).toBe('unsupported_distribution');
    expect(unsupported.diagnostics.some((d) => d.code === 'UNSUPPORTED_SYNTAX')).toBe(true);
  });

  it('strips credentials, query tokens, and fragments from both valid and malformed URLs', () => {
    const validWithToken = parseWrapperProperties(
      'maven',
      'distributionUrl=https://user:s3cr3t@repo.example/apache-maven-3.9.9-bin.zip?token=tok123#frag\n',
      '.mvn/wrapper/maven-wrapper.properties',
    );
    expect(validWithToken.status).toBe('ok');
    expect(validWithToken.distributionUrl).not.toContain('user');
    expect(validWithToken.distributionUrl).not.toContain('s3cr3t');
    expect(validWithToken.distributionUrl).not.toContain('tok123');
    expect(validWithToken.distributionUrl).not.toContain('frag');

    const malformedWithCreds = parseWrapperProperties(
      'gradle',
      'distributionUrl=https://alice:hunter2@bad host/gradle-8.10.2-bin.zip?apiKey=xyz#top\n',
      'gradle/wrapper/gradle-wrapper.properties',
    );
    expect(malformedWithCreds.distributionUrl).not.toContain('alice');
    expect(malformedWithCreds.distributionUrl).not.toContain('hunter2');
    expect(malformedWithCreds.distributionUrl).not.toContain('xyz');
    expect(malformedWithCreds.distributionUrl).not.toContain('top');

    const malformedWithAtInPassword = parseWrapperProperties(
      'gradle',
      'distributionUrl=https://alice:p@ssw0rd@bad host/gradle-8.10.2-bin.zip?token=t1\n',
      'gradle/wrapper/gradle-wrapper.properties',
    );
    expect(malformedWithAtInPassword.distributionUrl).not.toContain('alice');
    expect(malformedWithAtInPassword.distributionUrl).not.toContain('p@ssw0rd');
    expect(malformedWithAtInPassword.distributionUrl).not.toContain('ssw0rd');
    expect(malformedWithAtInPassword.distributionUrl).not.toContain('t1');
  });
});
