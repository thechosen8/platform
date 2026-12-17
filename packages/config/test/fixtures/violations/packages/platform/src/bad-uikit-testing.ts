// Violation fixture (review of PR #45): a package's source importing the kit's test helpers by path
import { text } from '../../ui-kit/src/testing/html.ts';

export const badHelper = text;
