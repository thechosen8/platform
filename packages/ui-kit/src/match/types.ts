// What the match shell gives a game's board, and what it gets back. The shell knows no game: it is
// handed the game's component by its caller (research R17) and passes the view through untouched.
import type { DecisionInfo } from '@chosen8/protocol';
import type { SeatPerson } from './seats.ts';

/** What the server said when it refused this seat's last action. */
export interface ActionRefusal {
  code: string;
  /** With `ILLEGAL`: the game's own code. */
  reason?: string;
  /** With `ILLEGAL`: what the game said about this seat's own action. */
  detail?: unknown;
}

export interface GameBoardProps {
  /** The game's view for this connection's viewer, exactly as the server built it. */
  view: unknown;
  /** The seat this connection plays, or null when it only watches. */
  seat: number | null;
  /** Who sits where. */
  people: SeatPerson[];
  /** The open decision, or null (countdown, between steps, after the end). */
  decision: DecisionInfo | null;
  /** Seats that have answered the open decision; never what they answered. */
  locked: number[];
  /** This seat's own unresolved submission; always null for a spectator. */
  mine: unknown;
  /** The game's events of the last step, for this viewer. */
  events: unknown[];
  /** Steps resolved so far. */
  step: number;
  /** This connection may answer the open decision now. */
  canAct: boolean;
  /** An action of this seat is on its way and has no answer yet. */
  pending: boolean;
  /** The refusal of this seat's last action, until it acts again or the step moves on. */
  refusal: ActionRefusal | null;
  /** Gives the shell an action to submit for this seat. */
  onaction: (action: unknown) => void;
}

/** A bot level the host can put on a seat: a key of the game's bots and its label. */
export interface BotChoice {
  id: string;
  label: string;
}
