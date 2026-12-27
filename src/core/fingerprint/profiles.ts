import {
  PROFILE_IDS,
  type FindingCategory,
  type Profile,
  type ProfileId,
} from '../domain/index.js';

const ALL_CATEGORIES: readonly FindingCategory[] = Object.freeze([
  'fingerprinting',
  'environment',
  'documentation',
  'runtime',
  'configuration',
]);

const GENERIC_CATEGORIES: readonly FindingCategory[] = Object.freeze([
  'fingerprinting',
  'documentation',
]);

const PROFILE_DEFINITIONS_BY_ID: Readonly<Record<ProfileId, Profile>> = Object.assign(
  Object.create(null) as Record<ProfileId, Profile>,
  {
    auto: Object.freeze({
      id: 'auto',
      name: 'Automatic',
      description: 'Automatically detects repository ecosystems and selects applicable profiles.',
      categories: ALL_CATEGORIES,
    }),
    node: Object.freeze({
      id: 'node',
      name: 'Node.js',
      description:
        'Node.js application or package checks covering manifests, lockfiles, runtimes, scripts, and environment references.',
      categories: ALL_CATEGORIES,
    }),
    php: Object.freeze({
      id: 'php',
      name: 'PHP',
      description:
        'PHP application or package checks covering Composer manifests, lockfiles, PHP versions, scripts, and environment references.',
      categories: ALL_CATEGORIES,
    }),
    java: Object.freeze({
      id: 'java',
      name: 'Java',
      description:
        'Maven or Gradle Java project checks covering build files, wrappers, toolchains, and environment references.',
      categories: ALL_CATEGORIES,
    }),
    'full-stack': Object.freeze({
      id: 'full-stack',
      name: 'Full-Stack',
      description:
        'Combined validation profile for repositories containing multiple supported application ecosystems.',
      categories: ALL_CATEGORIES,
    }),
    library: Object.freeze({
      id: 'library',
      name: 'Library',
      description:
        'Reusable package or library checks covering package metadata, build/test scripts, and publishing declarations.',
      categories: ALL_CATEGORIES,
    }),
    generic: Object.freeze({
      id: 'generic',
      name: 'Generic',
      description:
        'Fallback profile for repositories without confirmed ecosystem evidence, covering structure and documentation.',
      categories: GENERIC_CATEGORIES,
    }),
  } satisfies Record<ProfileId, Profile>,
);

const ORDERED_PROFILES: readonly Profile[] = Object.freeze(
  PROFILE_IDS.map((id) => PROFILE_DEFINITIONS_BY_ID[id]),
);

export function isProfileId(value: string): value is ProfileId {
  return Object.hasOwn(PROFILE_DEFINITIONS_BY_ID, value);
}

export function listProfiles(): readonly Profile[] {
  return ORDERED_PROFILES;
}

export function getProfileDefinition(id: ProfileId): Profile {
  if (!isProfileId(id)) {
    throw new RangeError(`Unsupported profile ID: ${JSON.stringify(id)}.`);
  }
  return PROFILE_DEFINITIONS_BY_ID[id];
}
