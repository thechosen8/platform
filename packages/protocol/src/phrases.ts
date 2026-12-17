// Quick phrases (contracts/realtime-protocol.md, section 8). Chat in protocol version 1 carries the id of
// a phrase and nothing else; the client shows its own text for the id, in the reader's language.
import { z } from 'zod';
import { named } from './names.ts';

/** The fixed list. An id is never reused for another meaning; a new phrase is a new id at the end. */
export const QUICK_PHRASES = [
  'gl',       // good luck
  'wp',       // well played
  'moment',   // one moment
  'thanks',
  'oops',
] as const;

export const QuickPhrase = named('QuickPhrase', z.enum(QUICK_PHRASES));
export type QuickPhrase = z.infer<typeof QuickPhrase>;
