import { refbid } from '@chosen8/refbid-rules';
import { broken } from './base.ts';

/**
 * `validate` tidies a bid with a number's method before it has checked that the bid is a number, so
 * a bid sent as text makes it throw. No fixed list of awkward values holds such an action: only the
 * generated ones find it, and shrinking brings it down to the empty text.
 */
export const validateThrowsOnText = broken(
  'validate-throws-on-text', 'validate', 'validate throws on a bid sent as text',
  { step: 0, says: /validate threw on the value \{"bid":""\} from seat 0: TypeError/ },
  {
    validate(view, seat, action) {
      const bid: unknown = typeof action === 'object' && action !== null ? action.bid : undefined;
      if (typeof bid === 'string') return refbid.validate(view, seat, { bid: Number((bid as unknown as number).toFixed(0)) });
      return refbid.validate(view, seat, action);
    },
  },
);
