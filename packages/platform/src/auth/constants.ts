const DAY_SECONDS = 24 * 60 * 60;

/** Where the library's routes are mounted (contracts/http-api.md section 1). */
export const AUTH_BASE_PATH = '/api/auth';
/**
 * The one lifetime the library has for every session: 90 days after its last refresh, which is
 * the guest's (spec FR-015). An account's session ends after 30 days without a refresh; that rule
 * is `resolveSession`'s, because the library has no second lifetime (research.md D6).
 */
export const SESSION_LIFETIME_SECONDS = 90 * DAY_SECONDS;
/** A session in use is refreshed at most once a day. */
export const SESSION_REFRESH_SECONDS = DAY_SECONDS;
/** The header in which the proxy gives the player's address; the only one read, here and in the server. */
export const CLIENT_ADDRESS_HEADER = 'x-forwarded-for';
/** Cookie names start with this; the session cookie is `chosen8.session_token` (`__Secure-` in front over https). */
export const COOKIE_PREFIX = 'chosen8';
