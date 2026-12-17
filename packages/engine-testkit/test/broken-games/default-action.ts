import { broken } from './base.ts';

/** The action the host plays for a seat that ran out of time is a card nobody holds. */
export const defaultActionIllegal = broken(
  'default-action-illegal', 'validate', 'defaultAction gives a bid the game refuses',
  { step: 0, says: /defaultAction gave \{"bid":99\} for seat 0 on the decision after step 0, which validate refuses \(NO_SUCH_CARD\)/ },
  { defaultAction: () => ({ bid: 99 }) },
);

/** It throws instead. No bot of the kit's matches is ever late, so only asking it directly shows either. */
export const defaultActionThrows = broken(
  'default-action-throws', 'validate', 'defaultAction throws',
  { step: 0, says: /defaultAction threw for seat 0 on the decision after step 0: Error: no default/ },
  { defaultAction: () => { throw new Error('no default'); } },
);
