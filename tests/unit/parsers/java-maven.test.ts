import { describe, expect, it } from 'vitest';

import { parseMavenPom } from '../../../src/parsers/java-maven.js';

describe('parseMavenPom', () => {
  it('parses namespaced pom.xml with coordinates, modules, properties, compiler, and toolchain declarations', () => {
    const pom = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<project xmlns="http://maven.apache.org/POM/4.0.0">',
      '  <groupId>com.acme</groupId>',
      '  <artifactId>demo-service</artifactId>',
      '  <version>1.0.0</version>',
      '  <packaging>jar</packaging>',
      '  <name>Demo Service</name>',
      '  <modules>',
      '    <module>api</module>',
      '    <module>core</module>',
      '  </modules>',
      '  <properties>',
      '    <java.version>21</java.version>',
      '    <maven.compiler.release>${java.version}</maven.compiler.release>',
      '    <maven.compiler.source>1.8</maven.compiler.source>',
      '    <maven.compiler.target>${parent.java.version}</maven.compiler.target>',
      '  </properties>',
      '  <build>',
      '    <pluginManagement>',
      '      <plugins>',
      '        <plugin>',
      '          <artifactId>maven-compiler-plugin</artifactId>',
      '          <configuration>',
      '            <release>21</release>',
      '          </configuration>',
      '        </plugin>',
      '      </plugins>',
      '    </pluginManagement>',
      '    <plugins>',
      '      <plugin>',
      '        <artifactId>maven-toolchains-plugin</artifactId>',
      '        <configuration>',
      '          <toolchains>',
      '            <jdk><version>17</version></jdk>',
      '          </toolchains>',
      '        </configuration>',
      '      </plugin>',
      '    </plugins>',
      '  </build>',
      '</project>',
    ].join('\n');

    const result = parseMavenPom(pom, 'services/demo/pom.xml');
    expect(result.metadata).toMatchObject({
      id: 'maven:services/demo/pom.xml',
      sourcePath: 'services/demo/pom.xml',
      directory: 'services/demo',
      valid: true,
      groupId: 'com.acme',
      artifactId: 'demo-service',
      version: '1.0.0',
      packaging: 'jar',
      name: 'Demo Service',
      modules: ['api', 'core'],
    });
    expect(result.metadata.properties['java.version']).toBe('21');

    // Resolved single-hop interpolation
    expect(
      result.metadata.javaDeclarations.some(
        (d) =>
          d.kind === 'maven_compiler_release' &&
          d.sourceProperty === 'maven.compiler.release' &&
          d.normalizedVersion === '21' &&
          d.resolved,
      ),
    ).toBe(true);
    // Legacy 1.8 -> 8
    expect(
      result.metadata.javaDeclarations.some(
        (d) => d.kind === 'maven_compiler_source' && d.normalizedVersion === '8',
      ),
    ).toBe(true);
    // Unresolved property reference
    expect(
      result.metadata.javaDeclarations.some(
        (d) =>
          d.kind === 'maven_compiler_target' && d.raw === '${parent.java.version}' && !d.resolved,
      ),
    ).toBe(true);
    // Toolchain JDK
    expect(
      result.metadata.javaDeclarations.some(
        (d) => d.kind === 'maven_toolchain_jdk' && d.normalizedVersion === '17' && d.resolved,
      ),
    ).toBe(true);
    expect(result.diagnostics.some((d) => d.code === 'DYNAMIC_DECLARATION')).toBe(true);
  });

  it('rejects XXE payloads and malformed XML without crashing', () => {
    const xxe =
      '<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><project><name>&xxe;</name></project>';
    const xxeRes = parseMavenPom(xxe, 'pom.xml');
    expect(xxeRes.metadata.valid).toBe(false);
    expect(xxeRes.diagnostics.some((d) => d.code === 'XML_UNSAFE_CONSTRUCT')).toBe(true);

    const bad = parseMavenPom('<project><artifactId>x</project>', 'pom.xml');
    expect(bad.metadata.valid).toBe(false);
    expect(bad.diagnostics.some((d) => d.code === 'MALFORMED_XML')).toBe(true);
  });

  it('normalizes 1.8.0 to 8, tags pluginManagement provenance, reads all toolchains/jdks, and flags XML limits as truncated', () => {
    const pom = [
      '<project>',
      '  <properties>',
      '    <maven.compiler.source>1.8.0</maven.compiler.source>',
      '    <maven.compiler.target>1.7.0</maven.compiler.target>',
      '  </properties>',
      '  <build>',
      '    <pluginManagement>',
      '      <plugins>',
      '        <plugin>',
      '          <artifactId>maven-compiler-plugin</artifactId>',
      '          <configuration><release>17</release></configuration>',
      '        </plugin>',
      '      </plugins>',
      '    </pluginManagement>',
      '    <plugins>',
      '      <plugin>',
      '        <artifactId>maven-toolchains-plugin</artifactId>',
      '        <configuration>',
      '          <toolchains>',
      '            <jdk><version>11</version></jdk>',
      '            <jdk><version>21</version></jdk>',
      '          </toolchains>',
      '          <toolchains>',
      '            <jdk><version>17</version></jdk>',
      '          </toolchains>',
      '        </configuration>',
      '      </plugin>',
      '    </plugins>',
      '  </build>',
      '</project>',
    ].join('\n');

    const res = parseMavenPom(pom, 'pom.xml');
    expect(
      res.metadata.javaDeclarations.some(
        (d) => d.kind === 'maven_compiler_source' && d.normalizedVersion === '8',
      ),
    ).toBe(true);
    expect(
      res.metadata.javaDeclarations.some(
        (d) => d.kind === 'maven_compiler_target' && d.normalizedVersion === '7',
      ),
    ).toBe(true);
    expect(
      res.metadata.javaDeclarations.some(
        (d) =>
          d.kind === 'maven_compiler_release' &&
          d.normalizedVersion === '17' &&
          d.sourceProperty === 'pluginManagement',
      ),
    ).toBe(true);
    const toolchainVersions = res.metadata.javaDeclarations
      .filter((d) => d.kind === 'maven_toolchain_jdk')
      .map((d) => d.normalizedVersion);
    expect(toolchainVersions).toEqual(['11', '21', '17']);

    const capped = parseMavenPom(pom, 'pom.xml', { maxEntriesPerDocument: 2 });
    expect(capped.truncated).toBe(true);
    expect(capped.metadata.javaDeclarations).toHaveLength(2);
    expect(capped.diagnostics.some((d) => d.code === 'LIMIT_REACHED')).toBe(true);

    const tooDeep = `${'<a>'.repeat(70)}x${'</a>'.repeat(70)}`;
    const deepRes = parseMavenPom(tooDeep, 'pom.xml');
    expect(deepRes.metadata.valid).toBe(false);
    expect(deepRes.truncated).toBe(true);
    expect(deepRes.diagnostics.some((d) => d.code === 'LIMIT_REACHED')).toBe(true);
  });
});
