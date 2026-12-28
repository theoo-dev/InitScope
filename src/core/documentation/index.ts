export {
  DEFAULT_DOCUMENTATION_LIMITS,
  DOCUMENTED_COMMAND_FAMILIES,
  DOCUMENTED_COMMAND_RUNNERS,
  validateDocumentationLimits,
  type DocumentationDiagnostic,
  type DocumentationDiagnosticCode,
  type DocumentationEvaluationOptions,
  type DocumentationEvaluationResult,
  type DocumentationLimits,
  type DocumentationStats,
  type DocumentationTruncationReason,
  type DocumentedCommandFamily,
  type DocumentedCommandKind,
  type DocumentedCommandRunner,
  type DocumentedCommandSource,
  type DocumentedCommandUncertaintyReason,
  type DocumentRuntimeEcosystem,
  type DocumentRuntimeRole,
  type ExtractedDocumentCommand,
  type ExtractedDocumentRuntimeMention,
  type ExtractedFileReference,
  type ExtractedInstallCommand,
  type FileReferenceKind,
  type InstallCommandManager,
} from './types.js';

export {
  DOCUMENTATION_RULE_IDS,
  DOCUMENTATION_RULES,
  getDocumentationRule,
  type DocumentationRuleId,
} from './rules.js';

export {
  extractDocumentationSignals,
  type DocumentExtractionResult,
  type ExtractDocumentationOptions,
} from './extractor.js';

export { evaluateDocumentationConsistency } from './evaluator.js';
