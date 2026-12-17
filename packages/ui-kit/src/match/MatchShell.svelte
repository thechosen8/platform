<script lang="ts">
  // The match page's shell. It owns the connection to one match (socket.ts) and shows, from what that
  // connection holds: the lobby, the countdown, the seats with their clocks, the game's board, the end
  // with the final ranking, and the chat of the connection's channel; and above them the notices
  // "connecting", "reconnecting" and what a player is told about their own seat.
  //
  // The shell knows no game. The caller hands it the game's board component (research R17) and the
  // shell passes the server's view to it untouched, with the seat this connection plays, or `null` for
  // a spectator: only a seated player is ever given a way to act.
  import type { Component, Snippet } from 'svelte';
  import ChatPanel from './ChatPanel.svelte';
  import Clock from './Clock.svelte';
  import FinalRanking from './FinalRanking.svelte';
  import Icon from './Icon.svelte';
  import Lobby from './Lobby.svelte';
  import SeatBar from './SeatBar.svelte';
  import SeatControls from './SeatControls.svelte';
  import { placementsOf } from './ranking.ts';
  import { peopleOf } from './seats.ts';
  import { createMatchConnection } from './socket.ts';
  import type { CommandResult, MatchConnection } from './socket.ts';
  import { abortedText, closedText, endedText, refusalText } from './text.ts';
  import type { ActionRefusal, BotChoice, GameBoardProps } from './types.ts';

  interface Props {
    matchId: string;
    /** The game's board, from the registry's interface entry point; null while it loads. */
    board: Component<GameBoardProps> | null;
    /** The bot levels of the game, for the host in the lobby. */
    bots?: readonly BotChoice[];
    /** The game's settings in the lobby, for the host. */
    lobbySettings?: Snippet;
    /** Where `connect` is asked; the page's own origin when left out. */
    apiBase?: string;
    /** A connection made by the caller (a test, or a page that keeps it across views). The shell makes its own otherwise. */
    connection?: MatchConnection;
  }
  let { matchId, board, bots = [], lobbySettings, apiBase, connection: given }: Props = $props();

  // One connection for the life of the shell: a page for another match mounts another shell.
  // svelte-ignore state_referenced_locally
  const connection: MatchConnection = given ?? createMatchConnection(apiBase === undefined ? { matchId } : { matchId, apiBase });
  // svelte-ignore state_referenced_locally
  const owned = given === undefined;

  // The clocks are drawn from the server's time by the estimate, four times a second.
  let tick = $state(0);
  $effect(() => {
    connection.start();
    const timer = setInterval(() => (tick += 1), 250);
    return () => {
      clearInterval(timer);
      if (owned) connection.stop();
    };
  });

  const held = $derived($connection);
  const now = $derived.by(() => {
    void tick;
    void held.offsetMs;
    return connection.serverNow();
  });

  const you = $derived(held.you);
  const match = $derived(held.match);
  const people = $derived(match === null ? [] : peopleOf(match.players, you));
  const ownSeat = $derived(you?.role === 'player' ? you.seat : null);
  const ownInfo = $derived(ownSeat === null || match === null ? undefined : match.seats.find((entry) => entry.seat === ownSeat));
  const over = $derived(match !== null && (match.phase === 'finished' || match.phase === 'aborted'));
  const online = $derived(held.status === 'open');
  const placements = $derived(held.result !== null && held.result.end !== 'aborted' ? placementsOf(held.result.outcome) : null);

  // This connection may answer the open decision: it plays a seat the decision asks, that seat is its
  // player's (not on autopilot, not left), and its answer can still be given or changed.
  const canAct = $derived(
    match !== null && match.phase === 'running' && match.decision !== null && ownSeat !== null && ownInfo !== undefined
      && match.decision.seats.includes(ownSeat) && ownInfo.controller === 'human' && ownInfo.left === null
      && (match.decision.revisable || match.mine === null),
  );

  let acting = $state(0);
  let refused = $state<{ step: number; refusal: ActionRefusal } | null>(null);
  const refusal = $derived(refused !== null && match !== null && refused.step === match.step ? refused.refusal : null);
  let lobbyNotice = $state<string | null>(null);
  let seatNotice = $state<string | null>(null);
  let reclaimedAt = $state<number | null>(null);
  const reclaimed = $derived(reclaimedAt !== null && match !== null && reclaimedAt === match.step);

  async function act(action: unknown): Promise<void> {
    const step = connection.get().match?.step ?? -1;
    acting += 1;
    refused = null;
    const result = await connection.act(action);
    acting -= 1;
    if (result.ok) return;
    const said: ActionRefusal = { code: result.code };
    if (result.error?.reason !== undefined) said.reason = result.error.reason;
    if (result.error?.detail !== undefined) said.detail = result.error.detail;
    refused = { step, refusal: said };
  }

  async function inLobby(command: Promise<CommandResult>): Promise<void> {
    const result = await command;
    lobbyNotice = result.ok ? null : refusalText(result.code);
  }

  async function reclaim(): Promise<void> {
    const step = connection.get().match?.step ?? -1;
    const result = await connection.reclaim();
    seatNotice = result.ok ? null : refusalText(result.code);
    if (result.ok) reclaimedAt = step;
  }

  async function resign(): Promise<void> {
    const result = await connection.resign();
    seatNotice = result.ok ? null : refusalText(result.code);
  }
</script>

<div class="match-shell" data-status={held.status} data-phase={match?.phase ?? (held.lobby === null ? 'none' : 'lobby')}>
  {#if held.status === 'reconnecting'}
    <p class="notice" role="status" data-notice="reconnecting">
      Reconnecting… What you already sent is kept and is sent again when the connection is back.
    </p>
  {:else if held.status === 'connecting' || held.status === 'idle'}
    <p class="notice" role="status" data-notice="connecting">Connecting to the match…</p>
  {:else if held.status === 'closed' && held.closed !== null && held.closed !== 'match-ended'}
    <p class="notice" role="status" data-notice="closed" data-closed={held.closed}>
      {closedText(held.closed)}
      {#if held.lobbyClosed !== null}
        {held.lobbyClosed === 'idle' ? 'Nobody did anything in it for a while.' : 'Its last player left.'}
      {/if}
    </p>
  {/if}

  {#if held.lobby !== null && held.lobbyClosed === null}
    <Lobby
      lobby={held.lobby}
      {bots}
      notice={lobbyNotice}
      disabled={!online}
      settings={lobbySettings}
      onseat={(seat) => inLobby(connection.seat(seat))}
      onleave={() => inLobby(connection.leave())}
      onbot={(seat, botId) => inLobby(connection.bot(seat, botId))}
      onremove={(userId) => inLobby(connection.remove(userId))}
      onstart={() => inLobby(connection.startMatch())}
    />
  {/if}

  {#if match !== null}
    <div class="match">
      <section class="status" aria-label="Match status">
        {#if you?.role === 'spectator'}
          <p class="watching" data-mark="watching"><Icon name="eye" /> You are watching this match.</p>
        {/if}
        {#if match.phase === 'countdown' && match.startsAt !== null}
          <p class="countdown" data-mark="countdown">The match is about to start. <Clock {now} startsAt={match.startsAt} /></p>
        {/if}
        {#if match.phase === 'aborted'}
          <p class="notice" role="status" data-notice="aborted">{abortedText(match.end?.reason ?? '')}</p>
        {:else if match.phase === 'finished'}
          <div class="end" data-mark="end">
            <h2>The match is over</h2>
            {#if held.result !== null && held.result.end !== 'aborted' && endedText(held.result.end) !== ''}
              <p>{endedText(held.result.end)}</p>
            {/if}
            {#if placements !== null}
              <FinalRanking {placements} {people} />
            {:else}
              <p>The final ranking is on the match's page once it has loaded again.</p>
            {/if}
          </div>
        {/if}
        {#if ownInfo !== undefined}
          <SeatControls part="notices" info={ownInfo} {over} disabled={!online} {reclaimed} onreclaim={reclaim} onresign={resign} />
        {/if}
        {#if seatNotice !== null}
          <p class="notice" role="alert" data-notice="seat-refusal">{seatNotice}</p>
        {/if}
      </section>

      <section class="seats" aria-label="Players">
        <SeatBar {people} seats={match.seats} decision={match.decision} locked={match.locked} timedOut={match.timedOut} {now} />
      </section>

      <section class="board" aria-label="Board">
        {#if refusal !== null}
          <p class="notice" role="alert" data-notice="act-refusal">{refusalText(refusal.code)}</p>
        {/if}
        {#if board === null}
          <p role="status">Loading the game…</p>
        {:else}
          {@const Board = board}
          <Board
            view={match.view}
            seat={ownSeat}
            {people}
            decision={match.decision}
            locked={match.locked}
            mine={ownSeat === null ? null : match.mine}
            events={match.events}
            step={match.step}
            {canAct}
            pending={acting > 0}
            {refusal}
            onaction={act}
          />
        {/if}
        {#if ownInfo !== undefined && ownInfo.left === null && !over}
          <!-- Below the board, away from the cards: leaving the match is the last thing on offer. -->
          <SeatControls part="resign" info={ownInfo} {over} disabled={!online} onreclaim={reclaim} onresign={resign} />
        {/if}
      </section>

      {#if you !== null && you.role !== 'visitor'}
        <aside class="talk">
          <ChatPanel
            channel={you.role === 'player' ? 'players' : 'spectators'}
            lines={held.chat}
            slowDown={held.slowDownUntil !== null && held.slowDownUntil > now - held.offsetMs}
            disabled={!online}
            onsend={(phrase) => void connection.chat(phrase)}
          />
        </aside>
      {/if}
    </div>
  {/if}
</div>

<style>
  .match-shell {
    display: grid;
    gap: 1rem;
    padding: 1rem;
  }

  .match {
    display: grid;
    gap: 1rem;
    grid-template-areas: 'status' 'seats' 'board' 'talk';
  }

  /* On a wide screen the board keeps the left; the seats and the chat stand beside it. */
  @media (min-width: 60rem) {
    .match {
      grid-template-columns: minmax(0, 1fr) 22rem;
      grid-template-areas: 'status status' 'board seats' 'board talk';
      grid-template-rows: auto auto 1fr;
      align-items: start;
    }
  }

  .status {
    grid-area: status;
    display: grid;
    gap: 0.5rem;
  }

  .seats {
    grid-area: seats;
  }

  .board {
    grid-area: board;
    display: grid;
    gap: 1rem;
    min-inline-size: 0;
  }

  .talk {
    grid-area: talk;
  }

  h2 {
    margin: 0;
    font-size: 1.25rem;
  }

  p {
    margin: 0;
  }

  .end {
    display: grid;
    gap: 0.5rem;
  }

  .watching,
  .countdown {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.375rem 0.75rem;
    font-weight: 700;
  }

  .notice {
    padding: 0.5rem 0.625rem;
    border: 1px solid;
    border-inline-start-width: 4px;
    border-radius: 0.25rem;
    font-weight: 700;
  }
</style>
