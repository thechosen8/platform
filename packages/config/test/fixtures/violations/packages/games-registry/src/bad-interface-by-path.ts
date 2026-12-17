// Violation fixture (review of PR #45): the registry's server-side source importing a game's interface and the kit by path
import { board } from '../../../games/refbid/ui/src/index.ts';
import { text } from '../../ui-kit/src/testing/html.ts';

export const badRegistrySource = [board, text];
