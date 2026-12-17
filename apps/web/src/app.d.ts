import type { Identity } from './lib/server/api.ts';

declare global {
  namespace App {
    interface Locals {
      /** Who the request's session belongs to, as the server says; null for a visitor. */
      identity: Identity | null;
    }
  }
}

export {};
