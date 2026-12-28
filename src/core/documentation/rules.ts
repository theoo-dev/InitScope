import type { ProfileId, Rule } from '../domain/index.js';
import { createNullProtoRecord } from './helpers.js';

export const DOCUMENTATION_RULE_IDS = ['DOC001', 'DOC002', 'DOC003', 'DOC004', 'DOC005'] as const;

export type DocumentationRuleId = (typeof DOCUMENTATION_RULE_IDS)[number];

const ALL_PROFILES: readonly ProfileId[] = Object.freeze([
  'auto',
  'node',
  'php',
  'java',
  'full-stack',
  'library',
  'generic',
]);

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

export const DOCUMENTATION_RULES: readonly Rule[] = Object.freeze([
  Object.freeze({
    id: 'DOC001',
    category: 'documentation',
    title: 'Documented Node package script is missing',
    description:
      'Reports recognizable npm, pnpm, or yarn script commands documented in README or CONTRIBUTING that are absent from the associated package.json scripts declaration.',
    defaultSeverity: 'warning',
    applicableProfiles: NODE_PROFILES,
    requiredInputs: Object.freeze(['markdown_documents', 'node_project_metadata']),
    supportLevel: 'stable',
  }),
  Object.freeze({
    id: 'DOC002',
    category: 'documentation',
    title: 'Documented Composer script is missing',
    description:
      'Reports recognizable custom Composer script commands documented in README or CONTRIBUTING that are absent from the associated composer.json scripts declaration. Built-in Composer commands are excluded.',
    defaultSeverity: 'warning',
    applicableProfiles: PHP_PROFILES,
    requiredInputs: Object.freeze(['markdown_documents', 'php_project_metadata']),
    supportLevel: 'stable',
  }),
  Object.freeze({
    id: 'DOC003',
    category: 'documentation',
    title: 'Documented Maven or Gradle build entry point is missing',
    description:
      'Reports recognizable Maven or Gradle build commands documented in README or CONTRIBUTING whose required build file (pom.xml, build.gradle, or build.gradle.kts) or explicitly referenced wrapper script is absent in the associated project scope.',
    defaultSeverity: 'warning',
    applicableProfiles: JAVA_PROFILES,
    requiredInputs: Object.freeze([
      'markdown_documents',
      'java_project_metadata',
      'java_wrapper_metadata',
    ]),
    supportLevel: 'stable',
  }),
  Object.freeze({
    id: 'DOC004',
    category: 'documentation',
    title: 'Documented setup or configuration file is missing',
    description:
      'Reports recognizable setup or configuration file references documented in README or CONTRIBUTING that are absent from the discovered repository inventory.',
    defaultSeverity: 'warning',
    applicableProfiles: ALL_PROFILES,
    requiredInputs: Object.freeze(['markdown_documents', 'file_inventory']),
    supportLevel: 'stable',
  }),
  Object.freeze({
    id: 'DOC005',
    category: 'documentation',
    title: 'Recognizable documented command could not be checked reliably',
    description:
      'Reports recognizable commands or documentation entries that cannot be verified conservatively due to unsupported syntax, workspace flags, conflicting or missing package-manager evidence, ambiguous project scope, unreadable or truncated documents, or incomplete metadata.',
    defaultSeverity: 'info',
    applicableProfiles: ALL_PROFILES,
    requiredInputs: Object.freeze(['markdown_documents']),
    supportLevel: 'heuristic',
  }),
]);

const RULES_BY_ID: Readonly<Record<string, Rule>> = Object.assign(
  createNullProtoRecord<Rule>(),
  Object.fromEntries(DOCUMENTATION_RULES.map((rule) => [rule.id, rule])),
);

export function getDocumentationRule(id: DocumentationRuleId): Rule {
  const rule = Object.hasOwn(RULES_BY_ID, id) ? RULES_BY_ID[id] : undefined;
  if (rule === undefined) {
    throw new RangeError(`Unknown documentation rule ID: ${JSON.stringify(id)}.`);
  }
  return rule;
}
