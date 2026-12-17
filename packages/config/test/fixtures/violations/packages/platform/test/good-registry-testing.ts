// Allowed for FR-009: a package's test may import the registry's testing hooks
import { testingOf } from '../../games-registry/src/testing.ts';

export const platformTestSubject = testingOf;
