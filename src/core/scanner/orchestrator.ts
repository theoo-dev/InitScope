import {
  buildConfigurationCrossValidationOptionsFromConfig,
  buildDiscoveryOptionsFromConfig,
  buildDocumentationOptionsFromConfig,
  buildEnvironmentOptionsFromConfig,
  buildProfileSelectionOptionsFromConfig,
  getEnabledAnalysisChecks,
  loadRepositoryConfig,
} from '../../config/index.js';
import { deriveSafeProjectName, readReadOnlyGitMetadata } from '../../git/index.js';
import { parseRepositoryMetadata } from '../../parsers/index.js';
import { evaluateConfigurationCrossValidation } from '../configuration/index.js';
import { discoverRepository } from '../discovery/index.js';
import { evaluateDocumentationConsistency } from '../documentation/index.js';
import { RULE_SET_VERSION, createScanReport, type Finding } from '../domain/index.js';
import { evaluateEnvironmentConsistency } from '../environment/index.js';
import { fingerprintRepository, selectProfiles } from '../fingerprint/index.js';
import {
  ReportValidationError,
  evaluateFailureThreshold,
  validateScanReport,
} from '../reports/index.js';
import type { RunRepositoryScanOptions, RunRepositoryScanResult } from './types.js';

/**
 * Executes the full read-only InitScope scan pipeline across Phases 3–9 and emits
 * one validated canonical `ScanReport` plus status-based threshold evaluation.
 *
 * Strictly independent of Commander.js and terminal/file presentation.
 */
export async function runRepositoryScan(
  options: RunRepositoryScanOptions,
): Promise<RunRepositoryScanResult> {
  const timestamp = (options.now ?? (() => new Date().toISOString()))();
  const ruleSetVersion = options.ruleSetVersion ?? RULE_SET_VERSION;
  const fs = options.fs;

  const evalEnv = options.evaluators?.evaluateEnvironment ?? evaluateEnvironmentConsistency;
  const evalDoc = options.evaluators?.evaluateDocumentation ?? evaluateDocumentationConsistency;
  const evalCfg = options.evaluators?.evaluateConfiguration ?? evaluateConfigurationCrossValidation;

  // 1. Load and validate repository configuration (CLI > explicit > auto > defaults).
  const resolvedConfig = await loadRepositoryConfig({
    targetPath: options.targetPath,
    cwd: options.cwd,
    configPath: options.configPath,
    noConfig: options.noConfig,
    cliOverrides: options.cliOverrides,
    fs,
    caseInsensitive: options.caseInsensitive,
  });

  // 2–3. Apply config exclusions/limits and discover repository inventory safely.
  const discovery = await discoverRepository(
    options.targetPath,
    buildDiscoveryOptionsFromConfig(resolvedConfig, {
      cwd: options.cwd,
      ...(fs !== undefined ? { fs } : {}),
      ...(options.caseInsensitive !== undefined
        ? { caseInsensitive: options.caseInsensitive }
        : {}),
    }),
  );

  // 4–5. Fingerprint repository inventory and select applicable profiles.
  const fingerprint = fingerprintRepository(discovery);
  const profileSelection = selectProfiles(
    fingerprint,
    buildProfileSelectionOptionsFromConfig(resolvedConfig),
  );

  // 6. Parse normalized ecosystem metadata without executing target code.
  const metadata = await parseRepositoryMetadata(discovery, fingerprint, {
    ...(fs !== undefined ? { fs } : {}),
  });

  const checks = getEnabledAnalysisChecks(resolvedConfig);

  // 7. Environment consistency (when enabled).
  const environmentResult = checks.environmentConsistency
    ? await evalEnv(
        discovery,
        buildEnvironmentOptionsFromConfig(resolvedConfig, {
          metadata,
          ...(fs !== undefined ? { fs } : {}),
        }),
      )
    : undefined;

  // 8. Documentation consistency (when enabled).
  const documentationResult = checks.documentationConsistency
    ? await evalDoc(
        discovery,
        metadata,
        buildDocumentationOptionsFromConfig(resolvedConfig, {
          ...(fs !== undefined ? { fs } : {}),
        }),
      )
    : undefined;

  // 9. Configuration cross-validation (explicitly gated by config toggle).
  // Reuses precomputed Phase 6/7 results when enabled to avoid double-reading files.
  const configurationResult = checks.configurationCrossValidation
    ? await evalCfg(
        discovery,
        metadata,
        buildConfigurationCrossValidationOptionsFromConfig(resolvedConfig, {
          ...(environmentResult !== undefined ? { environmentResult } : {}),
          ...(documentationResult !== undefined ? { documentationResult } : {}),
          ...(fs !== undefined ? { fs } : {}),
        }),
      )
    : undefined;

  // 10. Aggregate actual findings from enabled evaluators only.
  // Phase 8 already includes reused Phase 6/7 findings when enabled.
  const rawFindings: Finding[] =
    configurationResult !== undefined
      ? [...configurationResult.findings]
      : [...(environmentResult?.findings ?? []), ...(documentationResult?.findings ?? [])];

  // 11. Read best-effort read-only Git metadata and derive a safe project display name.
  const gitMeta = await readReadOnlyGitMetadata(discovery.canonicalRootPath, fs);
  const projectName = deriveSafeProjectName(discovery.canonicalRootPath);

  // 12–13. Create and validate ONE canonical ScanReport.
  const report = createScanReport({
    tool: {
      name: 'InitScope',
      version: options.toolVersion,
    },
    project: {
      name: projectName,
      ...(gitMeta.commit !== undefined ? { commit: gitMeta.commit } : {}),
      ...(gitMeta.branch !== undefined ? { branch: gitMeta.branch } : {}),
    },
    profiles: profileSelection.selectedProfiles,
    timestamp,
    ruleSetVersion,
    findings: rawFindings,
  });

  const validation = validateScanReport(report);
  if (!validation.valid) {
    throw new ReportValidationError(validation.issues);
  }

  // 14. Evaluate failure threshold strictly against canonical finding status.
  const threshold = evaluateFailureThreshold(
    validation.report,
    resolvedConfig.config.failurePolicy.failOn,
  );

  return {
    report: validation.report,
    threshold,
    resolvedConfig,
    discovery,
    fingerprint,
    profileSelection,
    metadata,
    ...(environmentResult !== undefined ? { environmentResult } : {}),
    ...(documentationResult !== undefined ? { documentationResult } : {}),
    ...(configurationResult !== undefined ? { configurationResult } : {}),
  };
}
