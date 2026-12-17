export { assertSendable, isOneAddress } from './mailer.ts';
export type { Mailer, MailMessage } from './mailer.ts';
export { createDevMailer } from './dev.ts';
export type { DevMailerOptions, DevTransportOptions, SmtpTransport, SmtpTransportFactory } from './dev.ts';
export { accountExistsMail, emailChangeNoticeMail, escapeHtml, newAddressInNotice, passwordResetMail, RESET_LINK_HOURS, VERIFY_LINK_HOURS, verifyEmailMail } from './templates.ts';
export type { MailContent } from './templates.ts';
export { createMailerForEnvironment, createSmtpMailer, MailDeliveryError, smtpTransportOptions } from './smtp.ts';
export type { MailerEnvironment, SelectedMailer, SmtpMailerOptions, SmtpMailerTransportFactory, SmtpTransportOptions } from './smtp.ts';
