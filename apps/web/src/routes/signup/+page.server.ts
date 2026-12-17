import { fail, redirect } from '@sveltejs/kit';
import { PRIVACY_VERSION, TERMS_VERSION } from '../../lib/legal.ts';
import { field, get, post, refusalText } from '../../lib/server/ask.ts';
import { identify } from '../../lib/server/identity.ts';
import { noteUpgrade } from '../../lib/server/upgrade-flash.ts';
import type { Actions, PageServerLoad } from './$types';

/** The age the form asks to confirm when the server could not be asked: the platform's default. */
const DEFAULT_MIN_AGE = 16;

type FieldName = 'email' | 'password' | 'handle' | 'age' | 'accept';

/** Which field a refusal is about, and what to say there. */
const BY_CODE: Readonly<Record<string, readonly [FieldName, string]>> = {
  INVALID_EMAIL: ['email', 'Enter an email address you can read mail at.'],
  PASSWORD_TOO_SHORT: ['password', 'The password needs at least 8 characters.'],
  PASSWORD_TOO_LONG: ['password', 'The password can have at most 128 characters.'],
  HANDLE_INVALID: ['handle', 'A handle has 3 to 20 letters, digits, underscores or hyphens and starts with a letter. Some names are not available.'],
  HANDLE_TAKEN: ['handle', 'That handle is taken. Choose another one.'],
  AGE_NOT_CONFIRMED: ['age', 'Confirm your age to create an account.'],
  TERMS_NOT_ACCEPTED: ['accept', 'Accept the terms and the privacy policy to create an account.'],
  // Saving a guest's progress (T044): the address has an account, and the guest is not merged into it (FR-019).
  UPGRADE_CONFLICT: ['email', 'That address belongs to an existing account. Use another address, or sign in to that account (this guest\'s progress stays behind).'],
};

const OWN: Readonly<Record<string, string>> = {
  GUEST_USE_UPGRADE: 'You are playing as a guest. Save your progress with the form below.',
  // Five accounts an hour from one network.
  RATE_LIMITED: 'Too many accounts were asked for from this network. Try again later.',
};

/** For a guest saving progress: five attempts a minute, and 20 refused ones an hour (research.md D8). */
const UPGRADE_OWN: Readonly<Record<string, string>> = {
  RATE_LIMITED: 'Too many attempts. Try again later.',
};

async function minAge(event: Parameters<PageServerLoad>[0]): Promise<number> {
  const answer = await get(event, '/api/auth/sign-up/requirements');
  const asked = answer.body['minAge'];
  return answer.status === 200 && typeof asked === 'number' && Number.isInteger(asked) && asked > 0 ? asked : DEFAULT_MIN_AGE;
}

export const load: PageServerLoad = async (event) => {
  const identity = await identify(event);
  if (identity !== null && !identity.isGuest) redirect(303, '/');
  return { minAge: await minAge(event), isGuest: identity?.isGuest === true };
};

export const actions: Actions = {
  // One form for a visitor and for a guest. A visitor's makes a new account; a guest's saves the
  // guest's progress by turning the guest itself into the account (`POST /api/me/upgrade`,
  // research.md D1), never by a plain sign-up, which the server refuses in a guest session.
  default: async (event) => {
    const identity = await identify(event);
    if (identity !== null && !identity.isGuest) redirect(303, '/');
    const upgrading = identity?.isGuest === true;
    const form = await event.request.formData();
    const email = field(form, 'email').trim();
    const handle = field(form, 'handle').trim();
    const accepted = field(form, 'accept') === 'yes';
    const age = field(form, 'age') === 'yes';
    // What goes back to the page when the sign-up is refused: never the password.
    const values = { email, handle, accept: accepted, age };

    const answer = await post(event, upgrading ? '/api/me/upgrade' : '/api/auth/sign-up/email', {
      email,
      password: field(form, 'password'),
      handle,
      // The versions of the texts this app shows; unaccepted, none is sent and the server refuses.
      termsVersion: accepted ? TERMS_VERSION : '',
      privacyVersion: accepted ? PRIVACY_VERSION : '',
      ageConfirmed: age,
    });
    if (answer.status === 200) {
      if (!upgrading) redirect(303, '/signup/done');
      // `/welcome` says once that the progress is saved, to this account only.
      const userId = answer.body['userId'];
      if (typeof userId === 'string') noteUpgrade(event.cookies, userId, event.url.protocol === 'https:');
      redirect(303, '/welcome');
    }
    // The guest was upgraded elsewhere in the meantime, or the session ended.
    if (answer.code === 'NOT_A_GUEST') redirect(303, '/');

    const about = BY_CODE[answer.code];
    const errors: Partial<Record<FieldName, string>> = about === undefined ? {} : { [about[0]]: about[1] };
    return fail(answer.status === 429 ? 429 : 400, { values, errors, problem: about === undefined ? refusalText(answer.code, upgrading ? UPGRADE_OWN : OWN) : '' });
  },
};
