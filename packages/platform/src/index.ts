// The root entry holds only what a page may import as well as the server: no mail library, no
// auth library. Mail is `@chosen8/platform/mail`; the authentication setup is
// `@chosen8/platform/auth`; test helpers are `@chosen8/platform/testing`.
export * from './handles/index.ts';
export { isPlaceholderEmail, PLACEHOLDER_EMAIL_DOMAIN, realEmailOrNull } from './auth/placeholder.ts';
