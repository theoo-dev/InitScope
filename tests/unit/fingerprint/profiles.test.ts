import { describe, expect, it } from 'vitest';

import { FINDING_CATEGORIES, PROFILE_IDS, type ProfileId } from '../../../src/core/domain/index.js';
import {
  getProfileDefinition,
  isProfileId,
  listProfiles,
} from '../../../src/core/fingerprint/profiles.js';

describe('profile registry', () => {
  it('lists all 7 approved profiles in canonical order without deferred containerized profile', () => {
    const profiles = listProfiles();
    expect(profiles.map((profile) => profile.id)).toEqual([...PROFILE_IDS]);
    expect(profiles.map((profile) => profile.id)).not.toContain('containerized');

    for (const profile of profiles) {
      expect(profile.name.trim().length).toBeGreaterThan(0);
      expect(profile.description.trim().length).toBeGreaterThan(0);
      expect(profile.categories.length).toBeGreaterThan(0);
      for (const category of profile.categories) {
        expect(FINDING_CATEGORIES).toContain(category);
      }
    }
  });

  it('returns valid metadata for every approved profile ID', () => {
    for (const id of PROFILE_IDS) {
      const def = getProfileDefinition(id);
      expect(def.id).toBe(id);
      expect(def.name.length).toBeGreaterThan(0);
      expect(def.description.length).toBeGreaterThan(0);
    }
  });

  it('guards profile IDs safely against unsupported and Object.prototype keys', () => {
    for (const id of PROFILE_IDS) {
      expect(isProfileId(id)).toBe(true);
    }

    for (const bad of [
      'containerized',
      'python',
      '__proto__',
      'toString',
      'constructor',
      'hasOwnProperty',
      '',
    ]) {
      expect(isProfileId(bad)).toBe(false);
      expect(() => getProfileDefinition(bad as ProfileId)).toThrow(RangeError);
    }
  });
});
