// The versions of the two texts this app shows at `/terms` and `/privacy`. The sign-up form sends
// them as what the person accepted, and the server refuses a sign-up whose versions are not its
// own (`TERMS_VERSION`, `PRIVACY_VERSION`): a changed text needs both changed together.
export const TERMS_VERSION = 'draft-1';
export const PRIVACY_VERSION = 'draft-1';

/** Passwords have 8 to 128 characters (spec FR-007); the server decides, the forms say it. */
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;
