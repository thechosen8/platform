// @chosen8/ui-kit/match: the client's connection to a match and the parts of the match page.
// The shell knows no game: a page hands it the game's board (research R17).
export { default as MatchShell } from './MatchShell.svelte';
export { default as SeatBar } from './SeatBar.svelte';
export { default as Clock } from './Clock.svelte';
export { default as FinalRanking } from './FinalRanking.svelte';
export { default as ChatPanel } from './ChatPanel.svelte';
export { default as Lobby } from './Lobby.svelte';
export { default as SeatControls } from './SeatControls.svelte';
export { default as SeatSymbol } from './SeatSymbol.svelte';
export { default as Icon } from './Icon.svelte';

export * from './clock.ts';
export * from './ranking.ts';
export * from './seats.ts';
export * from './socket.ts';
export * from './text.ts';
export type * from './types.ts';
