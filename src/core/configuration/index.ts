export {
  DEFAULT_CONFIGURATION_LIMITS,
  validateConfigurationLimits,
  type ConfigurationCrossValidationOptions,
  type ConfigurationCrossValidationResult,
  type ConfigurationDiagnostic,
  type ConfigurationDiagnosticCode,
  type ConfigurationLimits,
  type ConfigurationStats,
  type ConfigurationTruncationReason,
} from './types.js';

export {
  CONFIG_RULE_IDS,
  CONFIGURATION_RULE_IDS,
  CONFIGURATION_RULES,
  RUNTIME_RULE_IDS,
  getConfigurationRule,
  type ConfigurationRuleId,
} from './rules.js';

export {
  compareTuple,
  parseJavaConstraint,
  parseNodeConstraint,
  parsePhpConstraint,
  rangesIntersect,
  type ParsedVersionConstraint,
  type SemverTuple,
  type VersionInterval,
  type VersionRangeSet,
} from './versions.js';

export { evaluateConfigurationCrossValidation } from './evaluator.js';
