import { broken } from './base.ts';
import type { Bot } from './base.ts';

/** A bot that answers nothing at all: `undefined`, which is neither an action nor the null that passes. */
const silent: Bot = { label: 'Silent', strength: 0, decide: () => undefined as unknown as null };

export const silentBot = broken(
  'silent-bot', 'bots', 'a bot answers undefined',
  { step: 0, says: /bot "silent" in seat \d answered undefined to the decision after step 0; a bot answers with an action, or null to pass/ },
  {},
  { silent },
);
