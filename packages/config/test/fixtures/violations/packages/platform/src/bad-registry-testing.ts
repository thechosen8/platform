// Violation fixture for FR-009: a package's source importing the registry's testing hooks
import { testingOf } from '../../games-registry/src/testing.ts';

export const badPlatformTesting = testingOf;
