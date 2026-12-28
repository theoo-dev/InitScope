import type { ProfileId, Rule } from '../domain/index.js';
import { createNullProtoRecord } from './helpers.js';

export const RUNTIME_RULE_IDS = ['RNT001', 'RNT002', 'RNT003'] as const;

export const CONFIG_RULE_IDS = ['CFG001', 'CFG002', 'CFG003'] as const;

export const CONFIGURATION_RULE_IDS = [...RUNTIME_RULE_IDS, ...CONFIG_RULE_IDS] as const;

export type ConfigurationRuleId = (typeof CONFIGURATION_RULE_IDS)[number];

const NODE_PROFILES: readonly ProfileId[] = Object.freeze([
  'auto',
  'node',
  'full-stack',
  'library',
]);

const PHP_PROFILES: readonly ProfileId[] = Object.freeze(['auto', 'php', 'full-stack', 'library']);

const JAVA_PROFILES: readonly ProfileId[] = Object.freeze([
  'auto',
  'java',
  'full-stack',
  'library',
]);

export const CONFIGURATION_RULES: readonly Rule[] = Object.freeze([
  Object.freeze({
    id: 'RNT001',
    category: 'runtime',
    title: 'Node.js runtime version declarations conflict',
    description:
      'Compares normalized Node.js runtime declarations across package.json engines.node, .nvmrc, .node-version, and recognizable Markdown documentation within the same project scope.',
    defaultSeverity: 'warning',
    applicableProfiles: NODE_PROFILES,
    requiredInputs: Object.freeze([
      'node_project_metadata',
      'node_runtime_files',
      'documentation_runtime_mentions',
    ]),
    supportLevel: 'stable',
  }),
  Object.freeze({
    id: 'RNT002',
    category: 'runtime',
    title: 'PHP runtime version declarations conflict',
    description:
      'Compares normalized PHP version declarations across composer.json require.php, config.platform.php (accounting for its simulated platform semantics), .php-version, and recognizable documentation.',
    defaultSeverity: 'warning',
    applicableProfiles: PHP_PROFILES,
    requiredInputs: Object.freeze([
      'php_project_metadata',
      'php_runtime_files',
      'documentation_runtime_mentions',
    ]),
    supportLevel: 'stable',
  }),
  Object.freeze({
    id: 'RNT003',
    category: 'runtime',
    title: 'Java runtime or compiler version declarations conflict',
    description:
      'Compares Maven and Gradle Java version declarations and recognizable documentation respecting semantic roles (release, source, target, properties, and JDK toolchain).',
    defaultSeverity: 'warning',
    applicableProfiles: JAVA_PROFILES,
    requiredInputs: Object.freeze(['java_project_metadata', 'documentation_runtime_mentions']),
    supportLevel: 'stable',
  }),
  Object.freeze({
    id: 'CFG001',
    category: 'configuration',
    title: 'Node.js package-manager metadata and lockfiles conflict',
    description:
      'Detects contradictory package.json packageManager declarations and conflicting lockfiles within the same project scope while respecting root-workspace layouts.',
    defaultSeverity: 'warning',
    applicableProfiles: NODE_PROFILES,
    requiredInputs: Object.freeze(['node_project_metadata', 'node_lockfiles']),
    supportLevel: 'stable',
  }),
  Object.freeze({
    id: 'CFG002',
    category: 'configuration',
    title: 'Documented package-manager install command conflicts with project evidence',
    description:
      'Compares recognizable npm, pnpm, yarn, or unsupported install commands in README/CONTRIBUTING against the associated project packageManager and lockfile metadata.',
    defaultSeverity: 'warning',
    applicableProfiles: NODE_PROFILES,
    requiredInputs: Object.freeze([
      'node_project_metadata',
      'node_lockfiles',
      'documentation_install_commands',
    ]),
    supportLevel: 'stable',
  }),
  Object.freeze({
    id: 'CFG003',
    category: 'configuration',
    title: 'Java build entry points or wrapper configuration are inconsistent',
    description:
      'Detects dual Maven and Gradle build files in the same directory or inconsistent Maven/Gradle wrapper script and properties configurations.',
    defaultSeverity: 'warning',
    applicableProfiles: JAVA_PROFILES,
    requiredInputs: Object.freeze(['java_project_metadata', 'java_wrapper_metadata']),
    supportLevel: 'stable',
  }),
]);

const RULES_BY_ID: Readonly<Record<string, Rule>> = Object.assign(
  createNullProtoRecord<Rule>(),
  Object.fromEntries(CONFIGURATION_RULES.map((rule) => [rule.id, rule])),
);

export function getConfigurationRule(id: ConfigurationRuleId): Rule {
  const rule = Object.hasOwn(RULES_BY_ID, id) ? RULES_BY_ID[id] : undefined;
  if (rule === undefined) {
    throw new RangeError(`Unknown configuration rule ID: ${JSON.stringify(id)}.`);
  }
  return rule;
}
