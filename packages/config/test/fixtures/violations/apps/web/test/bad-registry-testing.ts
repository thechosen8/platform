// Violation fixture for FR-009: nothing under apps/ imports the registry's testing hooks, its tests included
import { testingOf } from '../../../packages/games-registry/src/testing.ts';

export const badWebTest = testingOf;
