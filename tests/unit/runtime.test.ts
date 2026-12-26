import { describe, expect, it } from 'vitest';

import { isSupportedNodeVersion } from '../../src/index.js';

describe('isSupportedNodeVersion', () => {
  it.each(['v24.0.0', '24.12.3', 'v26.0.0', '26.15.1'])(
    'accepts supported Node.js LTS release %s',
    (version) => {
      expect(isSupportedNodeVersion(version)).toBe(true);
    },
  );

  it.each(['v22.14.0', 'v25.0.0', 'v27.0.0'])(
    'rejects unsupported Node.js major version %s',
    (version) => {
      expect(isSupportedNodeVersion(version)).toBe(false);
    },
  );

  it.each(['v24.0.0-alpha.1', 'v26.0.0-rc.1', 'v27.0.0-alpha.1'])(
    'rejects prerelease Node.js version %s',
    (version) => {
      expect(isSupportedNodeVersion(version)).toBe(false);
    },
  );

  it.each(['', 'not-a-version', 'v24', 'v24.0', 'v24.0.0.1'])(
    'rejects malformed version string %j',
    (version) => {
      expect(isSupportedNodeVersion(version)).toBe(false);
    },
  );
});
