// Violation fixture: the protocol imports another package's file by path (004 T001).
import { same } from '../../engine/src/good.ts';

export const taken = same;
