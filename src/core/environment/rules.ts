import type { ProfileId, Rule } from '../domain/index.js';

export const ENV_VAR_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function isValidEnvironmentVariableName(name: string): boolean {
  return ENV_VAR_NAME_PATTERN.test(name);
}

export const ENVIRONMENT_RULE_IDS = ['ENV001', 'ENV002', 'ENV003'] as const;

export type EnvironmentRuleId = (typeof ENVIRONMENT_RULE_IDS)[number];

const APPLICABLE_PROFILES: readonly ProfileId[] = Object.freeze([
  'node',
  'php',
  'java',
  'full-stack',
  'library',
]);

export const ENVIRONMENT_RULES: readonly Rule[] = Object.freeze([
  Object.freeze({
    id: 'ENV001',
    category: 'environment',
    title: 'Referenced or required environment variable not documented in example file',
    description:
      'Reports statically recognized environment-variable references (or explicitly configured required variable names) that are absent from applicable .env.example, .env.sample, or .env.template files.',
    defaultSeverity: 'warning',
    applicableProfiles: APPLICABLE_PROFILES,
    requiredInputs: Object.freeze(['source_env_references', 'example_env_declarations']),
    supportLevel: 'stable',
  }),
  Object.freeze({
    id: 'ENV002',
    category: 'environment',
    title: 'Documented environment variable appears unused in supported static patterns',
    description:
      'Reports variables declared in safe example environment files that have no matching statically recognized reference in the applicable source files. Dynamic or unsupported access patterns may still use the variable.',
    defaultSeverity: 'info',
    applicableProfiles: APPLICABLE_PROFILES,
    requiredInputs: Object.freeze(['source_env_references', 'example_env_declarations']),
    supportLevel: 'heuristic',
  }),
  Object.freeze({
    id: 'ENV003',
    category: 'environment',
    title: 'Dynamic or whole-map environment access cannot be verified statically',
    description:
      'Reports environment-variable lookups whose key cannot be determined statically (such as computed keys, variables, template interpolation, or whole-map calls) so they are surfaced transparently instead of guessed.',
    defaultSeverity: 'info',
    applicableProfiles: APPLICABLE_PROFILES,
    requiredInputs: Object.freeze(['source_env_references']),
    supportLevel: 'stable',
  }),
]);

const RULES_BY_ID: Readonly<Record<string, Rule>> = Object.assign(
  Object.create(null) as Record<string, Rule>,
  Object.fromEntries(ENVIRONMENT_RULES.map((rule) => [rule.id, rule])),
);

export function getEnvironmentRule(id: EnvironmentRuleId): Rule {
  const rule = Object.hasOwn(RULES_BY_ID, id) ? RULES_BY_ID[id] : undefined;
  if (rule === undefined) {
    throw new RangeError(`Unknown environment rule ID: ${JSON.stringify(id)}.`);
  }
  return rule;
}
