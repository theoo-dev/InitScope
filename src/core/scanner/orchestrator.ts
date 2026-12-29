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
import {
  ScanCancelledError,
  type RunRepositoryScanOptions,
  type RunRepositoryScanResult,
  type ScanProgressStageId,
  type ScanProgressStatus,
} from './types.js';

const TOTAL_PROGRESS_STEPS = 6;

function assertNotAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new ScanCancelledError(
      'Repository scan was cancelled.',
      signal.reason !== undefined ? { cause: signal.reason } : undefined,
    );
  }
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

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
  const signal = options.signal;
  const emit = (
    stage: ScanProgressStageId,
    step: number,
    label: string,
    status: ScanProgressStatus,
  ): void => {
    options.onProgress?.({
      stage,
      step,
      totalSteps: TOTAL_PROGRESS_STEPS,
      label,
      status,
    });
  };

  const evalEnv = options.evaluators?.evaluateEnvironment ?? evaluateEnvironmentConsistency;
  const evalDoc = options.evaluators?.evaluateDocumentation ?? evaluateDocumentationConsistency;
  const evalCfg = options.evaluators?.evaluateConfiguration ?? evaluateConfigurationCrossValidation;

  // 1. Load and validate repository configuration (CLI > explicit > auto > defaults)
  //    and discover repository inventory safely.
  assertNotAborted(signal);
  emit('discover', 1, 'Discovering repository files', 'started');
  const resolvedConfig = await loadRepositoryConfig({
    targetPath: options.targetPath,
    cwd: options.cwd,
    configPath: options.configPath,
    noConfig: options.noConfig,
    cliOverrides: options.cliOverrides,
    fs,
    caseInsensitive: options.caseInsensitive,
  });

  assertNotAborted(signal);
  let discovery;
  try {
    discovery = await discoverRepository(
      options.targetPath,
      buildDiscoveryOptionsFromConfig(resolvedConfig, {
        cwd: options.cwd,
        ...(fs !== undefined ? { fs } : {}),
        ...(options.caseInsensitive !== undefined
          ? { caseInsensitive: options.caseInsensitive }
          : {}),
        ...(signal !== undefined ? { signal } : {}),
      }),
    );
  } catch (error) {
    if (error instanceof ScanCancelledError) {
      throw error;
    }
    if (signal?.aborted || isAbortError(error)) {
      throw new ScanCancelledError('Repository scan was cancelled.', { cause: error });
    }
    throw error;
  }
  emit('discover', 1, 'Discovering repository files', 'completed');

  // 2. Fingerprint repository inventory and select applicable profiles.
  assertNotAborted(signal);
  emit('fingerprint', 2, 'Identifying project technologies', 'started');
  const fingerprint = fingerprintRepository(discovery);
  const profileSelection = selectProfiles(
    fingerprint,
    buildProfileSelectionOptionsFromConfig(resolvedConfig),
  );
  emit('fingerprint', 2, 'Identifying project technologies', 'completed');

  // 3. Parse normalized ecosystem metadata without executing target code.
  assertNotAborted(signal);
  emit('parse', 3, 'Parsing project metadata', 'started');
  const metadata = await parseRepositoryMetadata(discovery, fingerprint, {
    ...(fs !== undefined ? { fs } : {}),
  });
  emit('parse', 3, 'Parsing project metadata', 'completed');

  const checks = getEnabledAnalysisChecks(resolvedConfig);

  // 4. Environment consistency (when enabled).
  assertNotAborted(signal);
  let environmentResult;
  if (checks.environmentConsistency) {
    emit('environment', 4, 'Checking environment consistency', 'started');
    environmentResult = await evalEnv(
      discovery,
      buildEnvironmentOptionsFromConfig(resolvedConfig, {
        metadata,
        ...(fs !== undefined ? { fs } : {}),
      }),
    );
    emit('environment', 4, 'Checking environment consistency', 'completed');
  } else {
    emit('environment', 4, 'Checking environment consistency', 'skipped');
  }

  // 5. Documentation consistency and configuration cross-validation (when enabled).
  assertNotAborted(signal);
  let documentationResult;
  let configurationResult;
  if (checks.documentationConsistency || checks.configurationCrossValidation) {
    emit('cross_validation', 5, 'Checking documentation and configuration', 'started');
    if (checks.documentationConsistency) {
      documentationResult = await evalDoc(
        discovery,
        metadata,
        buildDocumentationOptionsFromConfig(resolvedConfig, {
          ...(fs !== undefined ? { fs } : {}),
        }),
      );
    }

    assertNotAborted(signal);
    if (checks.configurationCrossValidation) {
      configurationResult = await evalCfg(
        discovery,
        metadata,
        buildConfigurationCrossValidationOptionsFromConfig(resolvedConfig, {
          ...(environmentResult !== undefined ? { environmentResult } : {}),
          ...(documentationResult !== undefined ? { documentationResult } : {}),
          ...(fs !== undefined ? { fs } : {}),
        }),
      );
    }
    emit('cross_validation', 5, 'Checking documentation and configuration', 'completed');
  } else {
    emit('cross_validation', 5, 'Checking documentation and configuration', 'skipped');
  }

  // 6. Aggregate actual findings, read Git metadata, build and validate ONE canonical ScanReport.
  assertNotAborted(signal);
  emit('report', 6, 'Generating scan report', 'started');
  const rawFindings: Finding[] =
    configurationResult !== undefined
      ? [...configurationResult.findings]
      : [...(environmentResult?.findings ?? []), ...(documentationResult?.findings ?? [])];

  let project;
  if (options.projectOverride !== undefined) {
    project = {
      name: options.projectOverride.name,
      ...(options.projectOverride.commit !== undefined
        ? { commit: options.projectOverride.commit }
        : {}),
      ...(options.projectOverride.branch !== undefined
        ? { branch: options.projectOverride.branch }
        : {}),
    };
  } else {
    const gitMeta = await readReadOnlyGitMetadata(discovery.canonicalRootPath, fs);
    const projectName = deriveSafeProjectName(discovery.canonicalRootPath);
    project = {
      name: projectName,
      ...(gitMeta.commit !== undefined ? { commit: gitMeta.commit } : {}),
      ...(gitMeta.branch !== undefined ? { branch: gitMeta.branch } : {}),
    };
  }

  const report = createScanReport({
    tool: {
      name: 'InitScope',
      version: options.toolVersion,
    },
    project,
    source: options.source ?? { kind: 'local' },
    profiles: profileSelection.selectedProfiles,
    timestamp,
    ruleSetVersion,
    findings: rawFindings,
  });

  const validation = validateScanReport(report);
  if (!validation.valid) {
    throw new ReportValidationError(validation.issues);
  }

  const threshold = evaluateFailureThreshold(
    validation.report,
    resolvedConfig.config.failurePolicy.failOn,
  );
  assertNotAborted(signal);
  emit('report', 6, 'Generating scan report', 'completed');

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
