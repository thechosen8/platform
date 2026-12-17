import type { Identity } from './lib/server/api.ts';

declare global {
  namespace App {
    interface Locals {
      /** Who the request's session belongs to, as the server says; null for a visitor, and until it was asked (`lib/server/identity.ts`). */
      identity: Identity | null;
      /** `Set-Cookie` lines of the server's answers to this request, to hand to the browser unchanged (`hooks.server.ts`). */
      cookieLines: string[];
    }
  }
}

export {};
