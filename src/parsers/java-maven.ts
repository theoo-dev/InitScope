import {
  capSortedStrings,
  compareOrdinal,
  createNullProtoRecord,
  directoryOf,
  normalizeJavaMajorVersion,
  sanitizeInlineText,
} from './helpers.js';
import {
  DEFAULT_PARSER_LIMITS,
  type JavaDeclarationKind,
  type JavaMavenProjectMetadata,
  type JavaVersionDeclaration,
  type ParserDiagnostic,
} from './types.js';
import { parseSafeXml, type SafeXmlElement } from './xml.js';

export interface MavenPomParseResult {
  readonly metadata: JavaMavenProjectMetadata;
  readonly diagnostics: readonly ParserDiagnostic[];
  readonly truncated: boolean;
}

const PROPERTY_REF_PATTERN = /^\$\{([A-Za-z0-9_.-]+)\}$/;

function findChild(element: SafeXmlElement, localName: string): SafeXmlElement | undefined {
  return element.children.find((child) => child.localName === localName);
}

function findChildText(element: SafeXmlElement, localName: string): string | undefined {
  const child = findChild(element, localName);
  if (child === undefined) {
    return undefined;
  }
  const sanitized = sanitizeInlineText(child.text);
  return sanitized.length > 0 ? sanitized : undefined;
}

function resolveJavaProperty(
  raw: string,
  properties: Readonly<Record<string, string>>,
  kind: JavaDeclarationKind,
  sourcePath: string,
  diagnostics: ParserDiagnostic[],
  sourceProperty?: string,
): JavaVersionDeclaration {
  const propRefMatch = PROPERTY_REF_PATTERN.exec(raw);
  let candidate = raw;
  if (propRefMatch?.[1] !== undefined) {
    const refKey = propRefMatch[1];
    if (Object.hasOwn(properties, refKey) && properties[refKey] !== undefined) {
      candidate = properties[refKey];
    } else {
      diagnostics.push({
        code: 'DYNAMIC_DECLARATION',
        message: `Unresolved Maven property reference "${raw}".`,
        source: sourcePath,
      });
      return {
        kind,
        raw,
        resolved: false,
        ...(sourceProperty !== undefined ? { sourceProperty } : {}),
      };
    }
  }

  const normalized = normalizeJavaMajorVersion(candidate);
  if (normalized !== undefined) {
    return {
      kind,
      raw,
      normalizedVersion: normalized,
      resolved: true,
      ...(sourceProperty !== undefined ? { sourceProperty } : {}),
    };
  }

  diagnostics.push({
    code: candidate.includes('${') ? 'DYNAMIC_DECLARATION' : 'UNSUPPORTED_SYNTAX',
    message: `Unable to normalize Maven Java version declaration "${sanitizeInlineText(raw, 64)}".`,
    source: sourcePath,
  });
  return {
    kind,
    raw,
    resolved: false,
    ...(sourceProperty !== undefined ? { sourceProperty } : {}),
  };
}

interface PluginEntry {
  readonly element: SafeXmlElement;
  readonly managed: boolean;
}

function collectPluginElements(root: SafeXmlElement): readonly PluginEntry[] {
  const build = findChild(root, 'build');
  if (build === undefined) {
    return [];
  }
  const result: PluginEntry[] = [];
  const directPlugins = findChild(build, 'plugins');
  if (directPlugins !== undefined) {
    for (const child of directPlugins.children) {
      if (child.localName === 'plugin') {
        result.push({ element: child, managed: false });
      }
    }
  }
  const pluginMgmt = findChild(build, 'pluginManagement');
  const mgmtPlugins = pluginMgmt !== undefined ? findChild(pluginMgmt, 'plugins') : undefined;
  if (mgmtPlugins !== undefined) {
    for (const child of mgmtPlugins.children) {
      if (child.localName === 'plugin') {
        result.push({ element: child, managed: true });
      }
    }
  }
  return result;
}

export function parseMavenPom(
  content: string,
  sourcePath: string,
  options: { readonly maxEntriesPerDocument?: number } = {},
): MavenPomParseResult {
  const maxEntries = options.maxEntriesPerDocument ?? DEFAULT_PARSER_LIMITS.maxEntriesPerDocument;
  const directory = directoryOf(sourcePath);
  const id = `maven:${sourcePath}`;
  const diagnostics: ParserDiagnostic[] = [];
  let truncated = false;

  const xmlResult = parseSafeXml(content, sourcePath);
  if (!xmlResult.ok) {
    return {
      metadata: {
        id,
        sourcePath,
        directory,
        valid: false,
        modules: [],
        properties: createNullProtoRecord<string>(),
        javaDeclarations: [],
      },
      diagnostics: [xmlResult.diagnostic],
      truncated: xmlResult.diagnostic.code === 'LIMIT_REACHED',
    };
  }

  const root = xmlResult.root;
  if (root.localName !== 'project') {
    diagnostics.push({
      code: 'MALFORMED_XML',
      message: `Expected Maven POM root element <project>, found <${root.localName}>.`,
      source: sourcePath,
    });
    return {
      metadata: {
        id,
        sourcePath,
        directory,
        valid: false,
        modules: [],
        properties: createNullProtoRecord<string>(),
        javaDeclarations: [],
      },
      diagnostics,
      truncated: false,
    };
  }

  const groupId = findChildText(root, 'groupId');
  const artifactId = findChildText(root, 'artifactId');
  const version = findChildText(root, 'version');
  const packaging = findChildText(root, 'packaging');
  const name = findChildText(root, 'name');

  const rawModules: string[] = [];
  const modulesElem = findChild(root, 'modules');
  if (modulesElem !== undefined) {
    for (const child of modulesElem.children) {
      if (child.localName === 'module') {
        rawModules.push(child.text);
      }
    }
  }
  const cappedModules = capSortedStrings(
    rawModules,
    maxEntries,
    'Maven modules',
    sourcePath,
    diagnostics,
  );
  const modules = cappedModules.values;
  truncated = truncated || cappedModules.truncated;

  const properties = createNullProtoRecord<string>();
  const propElem = findChild(root, 'properties');
  if (propElem !== undefined) {
    const entries: Array<[string, string]> = [];
    for (const child of propElem.children) {
      const value = sanitizeInlineText(child.text);
      if (value.length > 0) {
        entries.push([child.localName, value]);
      }
    }
    entries.sort((a, b) => compareOrdinal(a[0], b[0]));
    if (entries.length > maxEntries) {
      diagnostics.push({
        code: 'LIMIT_REACHED',
        message: `Truncated Maven properties to ${maxEntries} entries (found ${entries.length}).`,
        source: sourcePath,
      });
      truncated = true;
    }
    for (const [key, value] of entries.slice(0, maxEntries)) {
      properties[key] = value;
    }
  }

  const javaDeclarations: JavaVersionDeclaration[] = [];
  const propertyMappings: ReadonlyArray<readonly [string, JavaDeclarationKind]> = [
    ['java.version', 'maven_property'],
    ['maven.compiler.release', 'maven_compiler_release'],
    ['maven.compiler.source', 'maven_compiler_source'],
    ['maven.compiler.target', 'maven_compiler_target'],
  ];

  for (const [propKey, declKind] of propertyMappings) {
    if (Object.hasOwn(properties, propKey) && properties[propKey] !== undefined) {
      javaDeclarations.push(
        resolveJavaProperty(
          properties[propKey],
          properties,
          declKind,
          sourcePath,
          diagnostics,
          propKey,
        ),
      );
    }
  }

  for (const { element: plugin, managed } of collectPluginElements(root)) {
    const pluginArtifact = findChildText(plugin, 'artifactId');
    const config = findChild(plugin, 'configuration');
    if (config === undefined) {
      continue;
    }
    const sourceProperty = managed ? 'pluginManagement' : undefined;

    if (pluginArtifact === 'maven-compiler-plugin') {
      const fields: ReadonlyArray<readonly [string, JavaDeclarationKind]> = [
        ['release', 'maven_compiler_release'],
        ['source', 'maven_compiler_source'],
        ['target', 'maven_compiler_target'],
      ];
      for (const [field, kind] of fields) {
        const value = findChildText(config, field);
        if (value !== undefined) {
          javaDeclarations.push(
            resolveJavaProperty(value, properties, kind, sourcePath, diagnostics, sourceProperty),
          );
        }
      }
    } else if (pluginArtifact === 'maven-toolchains-plugin') {
      for (const toolchains of config.children) {
        if (toolchains.localName !== 'toolchains') {
          continue;
        }
        for (const jdk of toolchains.children) {
          if (jdk.localName !== 'jdk') {
            continue;
          }
          const jdkVersion = findChildText(jdk, 'version');
          if (jdkVersion !== undefined) {
            javaDeclarations.push(
              resolveJavaProperty(
                jdkVersion,
                properties,
                'maven_toolchain_jdk',
                sourcePath,
                diagnostics,
                sourceProperty,
              ),
            );
          }
        }
      }
    }
  }

  let cappedDeclarations: readonly JavaVersionDeclaration[] = javaDeclarations;
  if (javaDeclarations.length > maxEntries) {
    diagnostics.push({
      code: 'LIMIT_REACHED',
      message: `Truncated Maven Java declarations to ${maxEntries} entries (found ${javaDeclarations.length}).`,
      source: sourcePath,
    });
    cappedDeclarations = javaDeclarations.slice(0, maxEntries);
    truncated = true;
  }

  return {
    metadata: {
      id,
      sourcePath,
      directory,
      valid: true,
      ...(groupId !== undefined ? { groupId } : {}),
      ...(artifactId !== undefined ? { artifactId } : {}),
      ...(version !== undefined ? { version } : {}),
      ...(packaging !== undefined ? { packaging } : {}),
      ...(name !== undefined ? { name } : {}),
      modules,
      properties,
      javaDeclarations: cappedDeclarations,
    },
    diagnostics,
    truncated,
  };
}
