// The second half of non-interference: `GameTesting.hiddenBatch` (engine contract, section 6,
// rule 2). The first three copies give away a bid of the step that lays it face down, each by one of
// the three things the kit compares; no hidden variant of the state shows that, because both sides
// resolve the same batch. The fourth gives it away to the spectator alone. The last four are right
// as games and wrong in their hook.
import { refbid, refbidTesting } from '@chosen8/refbid-rules';
import type { RefbidView } from '@chosen8/refbid-rules';
import { broken } from './base.ts';
import type { Testing } from './base.ts';

/** The `card` event of the sequential variant, which names the bid, goes to everyone. */
export const cardToAll = broken(
  'card-to-all', 'nonInterference', 'the card event of the sequential variant is sent to all',
  { step: 1, says: /seat \d can tell the batch of step 1 from the other batch hiddenBatch gave it: the events of that step sent to seat \d differ at \$\[1\]\.card/ },
  {
    resolve(state, batch, rng) {
      const out = refbid.resolve(state, batch, rng);
      return { state: out.state, events: out.events.map((event) => (event.data.type === 'card' ? { to: 'all', data: event.data } : event)) };
    },
  },
);

/** Only the batches are varied: the state's own hidden variants would find these two first. */
const batchesOnly: Testing = { hiddenVariant: () => null, hiddenBatch: refbidTesting.hiddenBatch! };

/** Every view shows the bids laid face down in this round. */
export const viewShowsBids = broken(
  'view-shows-bids', 'nonInterference', 'the view shows the round\'s face-down bids',
  { step: 1, says: /can tell the batch of step 1 from the other batch hiddenBatch gave it: its view after that step differs at \$\.laid/ },
  {
    view(state, viewer) {
      const leaking: RefbidView & { laid: (number | null)[] } = { ...refbid.view(state, viewer), laid: [...state.bids] };
      return leaking;
    },
  },
  {},
  batchesOnly,
);

/** The spectator's view alone shows them: every seat's view is right. Found only when the spectator is asked too. */
export const spectatorViewShowsBids = broken(
  'spectator-view-shows-bids', 'nonInterference', 'the spectator\'s view shows the round\'s face-down bids',
  { step: 1, says: /^the spectator can tell the batch of step 1 from the other batch hiddenBatch gave it: its view after that step differs at \$\.laid/ },
  {
    view(state, viewer) {
      if (viewer !== 'spectator') return refbid.view(state, viewer);
      const leaking: RefbidView & { laid: (number | null)[] } = { ...refbid.view(state, viewer), laid: [...state.bids] };
      return leaking;
    },
  },
  {},
  batchesOnly,
);

/** The time the next decision allows depends on the bids laid face down. */
export const decisionShowsBids = broken(
  'decision-shows-bids', 'nonInterference', 'the decision after a bid depends on the card that was laid',
  { step: 1, says: /can tell the batch of step 1 from the other batch hiddenBatch gave it: the decision after that step differs at \$\.turnMs/ },
  {
    decision(state) {
      const open = refbid.decision(state);
      return open === null ? null : { ...open, turnMs: 30_000 + state.bids.reduce((sum: number, bid) => sum + (bid ?? 0), 0) };
    },
  },
  {},
  batchesOnly,
);

/** The hook hands back the batch it was given. */
export const batchIsTheBatch = broken(
  'batch-is-the-batch', 'nonInterference', 'hiddenBatch returns the real batch',
  { step: 0, says: /hiddenBatch gave seat 0 a batch for step 1 that is the real batch itself/ },
  {},
  {},
  { hiddenVariant: refbidTesting.hiddenVariant, hiddenBatch: (_state, _viewer, batch) => batch },
);

/** The hook bids a card nobody holds. */
export const batchIsIllegal = broken(
  'batch-is-illegal', 'nonInterference', 'hiddenBatch returns an action the game refuses',
  { step: 0, says: /hiddenBatch gave seat 0 a batch for step 1 in which the action of seat 0, \{"bid":99\}, is not legal on that seat's own view \(NO_SUCH_CARD\)/ },
  {},
  {},
  { hiddenVariant: refbidTesting.hiddenVariant, hiddenBatch: (_state, _viewer, batch) => batch.map(({ seat }) => ({ seat, action: { bid: 99 } })) },
);

/** The hook gives an action that is no action of the game at all: the action schema refuses it before `validate` sees it. */
export const batchOffSchema = broken(
  'batch-off-schema', 'nonInterference', 'hiddenBatch returns an action the action schema refuses',
  { step: 0, says: /hiddenBatch gave seat 0 a batch for step 1 in which the action of seat 0, \{"bid":"x"\}, is one the action schema refuses; every action is legal/ },
  {},
  {},
  {
    hiddenVariant: refbidTesting.hiddenVariant,
    hiddenBatch: (_state, _viewer, batch) => batch.map(({ seat }) => ({ seat, action: { bid: 'x' as unknown as number } })),
  },
);

/** The hook leaves the last seat out of the batch. */
export const batchOfOtherSeats = broken(
  'batch-of-other-seats', 'nonInterference', 'hiddenBatch returns a batch without one of the seats',
  { step: 0, says: /hiddenBatch gave seat 0 a batch for step 1 with other seats \(\[0,1\]\) than the real one \(\[0,1,2\]\)/ },
  {},
  {},
  { hiddenVariant: refbidTesting.hiddenVariant, hiddenBatch: (_state, _viewer, batch) => batch.slice(0, -1) },
);
