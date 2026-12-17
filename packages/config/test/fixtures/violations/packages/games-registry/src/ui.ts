// Stands for the registry's interface entry point (`@chosen8/games-registry/ui`). It alone in the
// registry's source may import a game's interface.
import { board } from '../../../games/refbid/ui/src/index.ts';

export const gameInterface = (): string => board;
