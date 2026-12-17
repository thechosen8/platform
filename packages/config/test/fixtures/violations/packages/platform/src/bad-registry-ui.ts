// Violation fixture for 004 T025: a package's source importing the registry's interface entry point
import { gameInterface } from '../../games-registry/src/ui.ts';

export const badPackageInterface = gameInterface;
