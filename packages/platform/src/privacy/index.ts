// Data rights (feature 003, User Story 6): the export, deletion and its hooks. The server imports
// this entry; it reaches the database, so a page does not.
export { deleteIdentity, findUnusedGuests, GUEST_UNUSED_DAYS, isRecentSignIn, REAUTH_WINDOW_MS } from './delete.ts';
export type { DeletionDeps, DeletionGuard, DeletionOutcome } from './delete.ts';
export {
  accountExporter,
  ACCOUNTS_EXPORTERS,
  buildExport,
  createExportRegistry,
  profileExporter,
  sessionsExporter,
  signInMethodsExporter,
} from './exporters.ts';
export type { DataExport, Exporter, ExportRegistry, ExportSection } from './exporters.ts';
export { createDeletionHooks, DeletionHookError } from './hooks.ts';
export type { DeletionHooks, DeletionReason, OnUserDeleted, UserDeletion } from './hooks.ts';
