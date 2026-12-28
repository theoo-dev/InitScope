export {
  DEFAULT_ENVIRONMENT_LIMITS,
  DYNAMIC_ENVIRONMENT_ACCESS_PATTERNS,
  ENVIRONMENT_SOURCE_LANGUAGES,
  STATIC_ENVIRONMENT_ACCESS_PATTERNS,
  validateEnvironmentLimits,
  type DynamicEnvironmentAccess,
  type DynamicEnvironmentAccessPattern,
  type EnvironmentAccessPattern,
  type EnvironmentDiagnostic,
  type EnvironmentDiagnosticCode,
  type EnvironmentEvaluationOptions,
  type EnvironmentEvaluationResult,
  type EnvironmentEvaluationStats,
  type EnvironmentLimits,
  type EnvironmentProjectScope,
  type EnvironmentSourceLanguage,
  type EnvironmentTruncationReason,
  type ExampleEnvDeclaration,
  type ExampleEnvFileKind,
  type ExampleEnvFileRecord,
  type StaticEnvironmentAccessPattern,
  type StaticEnvironmentReference,
} from './types.js';

export {
  ENV_VAR_NAME_PATTERN,
  ENVIRONMENT_RULE_IDS,
  ENVIRONMENT_RULES,
  getEnvironmentRule,
  isValidEnvironmentVariableName,
  type EnvironmentRuleId,
} from './rules.js';

export {
  getExampleEnvFileKind,
  isSafeExampleEnvFilename,
  parseExampleEnvFile,
  type ExampleEnvParseResult,
} from './example-parser.js';

export {
  extractEnvironmentReferences,
  getEnvironmentSourceLanguage,
  type SourceExtractionResult,
} from './source-extractor.js';

export { evaluateEnvironmentConsistency } from './evaluator.js';
