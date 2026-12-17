import { refbid } from '@chosen8/refbid-rules';
import type { RefbidEvent, RefbidView } from '@chosen8/refbid-rules';
import { broken } from './base.ts';

/** The clock is read into an event only: every state and batch of two runs is the same. */
export const clockInEvent = broken(
  'clock-in-event', 'determinism', 'resolve writes Date.now into an event',
  { step: 1, says: /played a second time, the events of step 1 differ at \$\[0\]\.data\.at/ },
  {
    resolve(state, batch, rng) {
      const out = refbid.resolve(state, batch, rng);
      return {
        state: out.state,
        events: out.events.map((event) => {
          const stamped: RefbidEvent & { at: number } = { ...event.data, at: Date.now() };
          return { to: event.to, data: stamped };
        }),
      };
    },
  },
);

/** The clock is read into the view only: states, batches and events are the same, what is sent is not. */
export const clockInView = broken(
  'clock-in-view', 'determinism', 'view writes Date.now into the view',
  { step: 0, says: /played a second time, the host's effects differ although every state and event is the same/ },
  {
    view(state, viewer) {
      const stamped: RefbidView & { seenAt: number } = { ...refbid.view(state, viewer), seenAt: Date.now() };
      return stamped;
    },
  },
);
