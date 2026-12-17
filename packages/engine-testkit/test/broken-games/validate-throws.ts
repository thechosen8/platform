import { refbid } from '@chosen8/refbid-rules';
import { broken } from './base.ts';

/** `validate` reads the bid before it looks at what it was given, so `null` makes it throw. */
export const validateThrows = broken('validate-throws', 'validate', 'validate throws on null', { step: 0, says: /validate threw on the value null from seat 0/ }, {
  validate(view, seat, action) {
    const { bid } = action;
    return refbid.validate(view, seat, { bid });
  },
});
