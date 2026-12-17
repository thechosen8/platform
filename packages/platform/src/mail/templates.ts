import { isOneAddress } from './mailer.ts';

/** Subject and both bodies of a message; the caller adds the recipient. */
export interface MailContent {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

const PLATFORM_NAME = 'CHOSEN8';

/** Spec FR-008 and FR-009. The server's token lifetimes are set to the same numbers. */
export const VERIFY_LINK_HOURS = 24;
export const RESET_LINK_HOURS = 1;

const CONTROL_RUN = /[\p{Cc}\p{Zl}\p{Zp}]+/gu;
const FORMAT_CHARACTERS = /\p{Cf}/gu;

/**
 * Whatever a player supplied, on one line and visible: invisible format characters (bidi
 * overrides, zero-width characters) are removed, line breaks and other control characters
 * become a space.
 */
function oneLine(value: string): string {
  return value.replace(FORMAT_CHARACTERS, '').replace(CONTROL_RUN, ' ').trim();
}

/** Makes text safe between tags and inside a double-quoted attribute. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isWholeWebAddress(url: string): boolean {
  if (!/^https?:\/\/\S+$/i.test(url)) return false;
  try {
    new URL(url);
    return true;
  } catch {
    return false;
  }
}

/** Accepts only a whole, valid http or https address without spaces; anything else is a programming error. */
function link(url: string): string {
  if (!isWholeWebAddress(url)) {
    throw new RangeError('mail: a link must be a whole http or https address');
  }
  return url;
}

type Block = { readonly kind: 'text'; readonly text: string } | { readonly kind: 'link'; readonly url: string };

const say = (text: string): Block => ({ kind: 'text', text });

/** Builds both bodies from the same blocks, so the plain-text and HTML parts cannot drift apart. */
function compose(subject: string, handle: string, blocks: readonly Block[]): MailContent {
  const greeting = `Hello ${oneLine(handle)},`;
  const signature = `${PLATFORM_NAME}`;

  const text = [greeting, ...blocks.map((block) => (block.kind === 'link' ? block.url : block.text)), signature].join('\n\n');

  const paragraph = (inner: string): string => `<p style="margin:0 0 16px">${inner}</p>`;
  const body = [
    paragraph(escapeHtml(greeting)),
    ...blocks.map((block) =>
      block.kind === 'link'
        ? paragraph(`<a href="${escapeHtml(block.url)}">${escapeHtml(block.url)}</a>`)
        : paragraph(escapeHtml(block.text)),
    ),
    paragraph(escapeHtml(signature)),
  ].join('\n');

  const html = [
    '<!doctype html>',
    '<html lang="en">',
    `<head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>`,
    '<body style="margin:0;padding:24px;font-family:system-ui,sans-serif;font-size:16px;line-height:1.5;color:#1b1b1b;background:#ffffff">',
    body,
    '</body>',
    '</html>',
    '',
  ].join('\n');

  return { subject, text: `${text}\n`, html };
}

/** Sent on sign-up, on a resend and to the new address on an email change (spec FR-008). */
export function verifyEmailMail(input: { readonly handle: string; readonly verifyUrl: string }): MailContent {
  return compose(`Confirm your email address for ${PLATFORM_NAME}`, input.handle, [
    say(`Open this link to confirm that this email address is yours:`),
    { kind: 'link', url: link(input.verifyUrl) },
    say(`The link works for ${VERIFY_LINK_HOURS} hours. If you ask for a new one, only the newest link works.`),
    say(`If you did not create an account or change your address on ${PLATFORM_NAME}, you can ignore this message.`),
  ]);
}

/** Sent when a password reset is requested (spec FR-009). */
export function passwordResetMail(input: { readonly handle: string; readonly resetUrl: string }): MailContent {
  return compose(`Reset your ${PLATFORM_NAME} password`, input.handle, [
    say(`Open this link to choose a new password:`),
    { kind: 'link', url: link(input.resetUrl) },
    say(`The link works once, for ${RESET_LINK_HOURS} hour. Setting a new password signs you out on your other devices.`),
    say(`If you did not ask for this, you can ignore this message and your password stays as it is.`),
  ]);
}

/**
 * How the new address is written in the notice to the old one: in full. The owner may decide to
 * hide part of it (research.md D8); this is the one place that would change.
 */
export function newAddressInNotice(newEmail: string): string {
  return newEmail;
}

/** Sent to the old address when an email change is requested (spec edge case "A player changes their email address"). */
export function emailChangeNoticeMail(input: { readonly handle: string; readonly newEmail: string }): MailContent {
  if (!isOneAddress(input.newEmail)) {
    throw new RangeError('mail: the new address must be one bare address');
  }
  return compose(`Your ${PLATFORM_NAME} email address is being changed`, input.handle, [
    say(`Someone signed in to your account asked to change its email address to ${newAddressInNotice(input.newEmail)}.`),
    say(`The change happens only after that new address is confirmed. Until then this address stays on your account.`),
    say(
      `If this was not you, sign in and change your password now, then sign out your other sessions in your account settings.`,
    ),
  ]);
}

/**
 * Sent to the owner of an address when someone tries to create an account with it again (review
 * of PR #38, finding 7). It carries no link that does anything: it names the site's two pages to
 * go to. The wording is a draft until the owner has read it.
 */
export function accountExistsMail(input: { readonly handle: string; readonly signInUrl: string; readonly resetUrl: string }): MailContent {
  return compose(`You already have a ${PLATFORM_NAME} account`, input.handle, [
    say(`Someone tried to create a ${PLATFORM_NAME} account with this email address. It already has one, so no new account was made and nothing about yours changed.`),
    say(`If that was you, sign in instead:`),
    { kind: 'link', url: link(input.signInUrl) },
    say(`If you no longer know your password, set a new one here:`),
    { kind: 'link', url: link(input.resetUrl) },
    say(`If it was not you, you can ignore this message.`),
  ]);
}
