<script lang="ts">
  // The refbid board for one viewer (RULES.md; spec 004 FR-030): the prize of the round, every seat
  // with its score and what it is doing, the viewer's own hand as a form that gives back a bid, and
  // the finished rounds. It draws a seat's view or the spectator's, both variants, 2 to 8 seats, and
  // only what the view holds: a spectator's view has no hand, so a spectator is shown none and has
  // nothing to send.
  //
  // By keyboard: the hand is a group of radio buttons (Tab reaches it, the arrow keys move in it) and
  // a submit button; Enter in the group places the bid. Every target is at least 48 px high and wide.
  // Seats are named and carry their own symbol; a bot is marked by the word "Bot". Motion is only
  // added where the device does not ask for less.
  import { CARDS } from '@chosen8/refbid-rules';
  import { Icon, SeatSymbol, nameOf } from '@chosen8/ui-kit/match';
  import type { GameBoardProps } from '@chosen8/ui-kit/match';
  import {
    ROUND_STATUS_TEXT, asView, bidOfMine, describeRound, matched, previewBid, refusalText, roundStatus, sideScores,
  } from './board.ts';

  let { view: given, seat, people, locked, mine, step, canAct, pending, refusal, onaction }: GameBoardProps = $props();

  const view = $derived(asView(given));
  const name = (of: number): string => nameOf(people, of);
  const hand = $derived(seat === null || view === null || view.hand === null ? null : view.hand);
  const sealed = $derived(view?.options.variant === 'sealed');
  /** The bid the server holds for this seat in the round being played. */
  const placed = $derived(view === null || seat === null ? null : sealed ? bidOfMine(mine) : view.ownBid);

  // The card picked in the form, for the step it was picked in; before a pick, the bid already placed.
  let picked = $state<{ step: number; card: number } | null>(null);
  let askedWithout = $state(-1);
  const chosen = $derived(picked !== null && picked.step === step && (hand?.includes(picked.card) ?? false) ? picked.card : placed);
  const preview = $derived(view === null || seat === null || chosen === null ? null : previewBid(view, seat, chosen));
  const lastRound = $derived(view === null ? undefined : view.rounds.at(-1));
  const sides = $derived(view === null ? null : sideScores(view));

  function submit(event: SubmitEvent): void {
    event.preventDefault();
    if (!canAct || view === null || seat === null) return;
    if (chosen === null) {
      askedWithout = step;
      return;
    }
    if (preview !== null && !preview.ok) return;
    onaction({ bid: chosen });
  }
</script>

{#if view === null}
  <p role="status">The board cannot be shown yet.</p>
{:else}
  <div class="refbid" data-variant={view.options.variant} data-viewer={seat === null ? 'spectator' : 'seat'}>
    <header class="round">
      <h2>{view.over ? 'All thirteen rounds are played' : `Round ${view.round} of ${CARDS}`}</h2>
      <p class="variant">
        {sealed ? 'Sealed bids: everyone bids at once, and a bid can be changed until the last one is in.' : 'Bids in turn: one seat at a time, face down, and a bid is final.'}
      </p>
    </header>

    {#if !view.over && view.prize !== null}
      <div class="prize" data-prize={view.prize}>
        <div class="card big" aria-hidden="true"><span class="label">Prize</span><span class="value">{view.prize}</span></div>
        <p>
          <strong>This round's prize is {view.prize}.</strong>
          {view.deckSize === 0 ? 'It is the last one.' : view.deckSize === 1 ? 'One more prize is face down.' : `${view.deckSize} more prizes are face down.`}
          The highest bid that nobody else matched wins it.
        </p>
      </div>
    {/if}

    <table class="table" data-testid="refbid-seats">
      <caption>The table</caption>
      <thead>
        <tr>
          <th scope="col">Seat</th>
          <th scope="col" class="num">Score</th>
          <th scope="col" class="num">Cards</th>
          <th scope="col">This round</th>
        </tr>
      </thead>
      <tbody>
        {#each view.scores as score, at (at)}
          {@const status = roundStatus(view, at, locked)}
          {@const person = people.find((entry) => entry.seat === at)}
          <tr data-seat={at} data-status={status}>
            <th scope="row">
              <span class="who">
                <SeatSymbol seat={at} size={24} />
                <span class="name">{name(at)}</span>
                {#if person?.bot}<span class="chip"><Icon name="bot" size={16} /> Bot</span>{/if}
                {#if at === seat}<span class="chip">You</span>{/if}
                {#if view.teams[at] !== null && view.teams[at] !== undefined}<span class="team">Team {(view.teams[at] ?? 0) + 1}</span>{/if}
              </span>
            </th>
            <td class="num">{score}</td>
            <td class="num">{view.handSizes[at] ?? 0}</td>
            <td>
              <span class="status">
                {#if status === 'bid'}<Icon name="check" size={16} />{:else if status === 'bidding' || status === 'choosing'}<Icon name="dots" size={16} />{/if}
                {ROUND_STATUS_TEXT[status]}
              </span>
              {#if !sealed && !view.over && view.firstBidder === at}<span class="first">first bidder</span>{/if}
            </td>
          </tr>
        {/each}
      </tbody>
    </table>

    {#if sides !== null}
      <ul class="sides" aria-label="Team scores">
        {#each sides as side (side.team)}
          <li data-team={side.team}><strong>Team {side.team + 1}: {side.score}</strong> ({side.seats.map(name).join(', ')})</li>
        {/each}
      </ul>
    {/if}

    {#if seat === null}
      <p class="watching" data-mark="spectator-board">You are watching. Hands and face-down bids stay hidden until the reveal.</p>
    {:else if hand !== null && !view.over}
      {#if canAct}
        <form class="hand" onsubmit={submit} data-testid="refbid-hand">
          <fieldset>
            <legend>{placed === null ? 'Your hand: choose a card to bid' : `Your hand: your bid is ${placed}; choose another card to change it`}</legend>
            <div class="cards">
              {#each hand as card (card)}
                <label class="card" data-card={card}>
                  <input type="radio" name="bid" value={card} checked={chosen === card} onchange={() => (picked = { step, card })} />
                  <span class="value">{card}</span>
                  {#if placed === card}<span class="tag" data-tag="placed">your bid</span>{:else}<span class="tag pick">chosen</span>{/if}
                </label>
              {/each}
            </div>
          </fieldset>
          <div class="send">
            <button type="submit" data-action="bid">
              {chosen === null ? 'Place bid' : placed === null ? `Place bid: ${chosen}` : chosen === placed ? `Keep bid: ${chosen}` : `Change bid to ${chosen}`}
            </button>
            {#if pending}<span role="status">Sending your bid…</span>{/if}
          </div>
          {#if chosen === null && askedWithout === step}
            <p class="problem" role="alert">Choose a card first.</p>
          {:else if preview !== null && !preview.ok}
            <p class="problem" role="alert" data-problem="preview">{preview.text}</p>
          {/if}
          {#if refusal !== null}
            <p class="problem" role="alert" data-problem="refusal">{refusal.code === 'ILLEGAL' && refusal.reason !== undefined ? refusalText(refusal.reason) : 'Your bid was not taken.'}</p>
          {/if}
        </form>
      {:else}
        <div class="hand" data-testid="refbid-hand-waiting">
          <p class="legend">
            {#if placed !== null}
              Your bid this round is <strong data-own-bid={placed}>{placed}</strong>, face down until the reveal.
            {:else if !sealed && view.nextBidder !== null && view.nextBidder !== seat}
              It is {name(view.nextBidder)}'s turn to bid.
            {:else}
              You cannot bid right now.
            {/if}
          </p>
          <ul class="cards" aria-label="Your hand">
            {#each hand as card (card)}
              <li class="card still" data-card={card}><span class="value">{card}</span>{#if placed === card}<span class="tag" data-tag="placed">your bid</span>{/if}</li>
            {/each}
          </ul>
        </div>
      {/if}
    {/if}

    <section class="rounds" aria-label="Finished rounds">
      <p class="last" aria-live="polite" data-testid="refbid-last-round">
        {lastRound === undefined ? 'No round is finished yet.' : describeRound(lastRound, view.rounds.length, name)}
      </p>
      {#if view.rounds.length > 0}
        <details>
          <summary>All finished rounds ({view.rounds.length})</summary>
          <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
          <div class="scroll" role="region" aria-label="All finished rounds" tabindex="0">
            <table>
              <thead>
                <tr>
                  <th scope="col">Round</th>
                  <th scope="col" class="num">Prize</th>
                  {#each view.scores as _score, at (at)}<th scope="col" class="num">{name(at)}</th>{/each}
                  <th scope="col">Winner</th>
                </tr>
              </thead>
              <tbody>
                {#each view.rounds as round, index (index)}
                  <tr>
                    <th scope="row">{index + 1}</th>
                    <td class="num">{round.prize}</td>
                    {#each round.bids as bid, at (at)}
                      <td class="num">{bid}{#if round.winner === at}<span class="note"> won</span>{:else if matched(round, at)}<span class="note"> matched</span>{/if}</td>
                    {/each}
                    <td>{round.winner === null ? 'Nobody' : name(round.winner)}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        </details>
      {/if}
    </section>
  </div>
{/if}

<style>
  .refbid {
    display: grid;
    gap: 1rem;
  }

  h2 {
    margin: 0;
    font-size: 1.25rem;
  }

  p {
    margin: 0;
  }

  .variant,
  .first,
  .team,
  .note,
  .legend {
    font-size: 0.875rem;
  }

  .prize {
    display: flex;
    align-items: center;
    gap: 0.75rem 1rem;
  }

  .card {
    position: relative;
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    min-inline-size: 48px;
    min-block-size: 64px;
    padding: 0.25rem;
    border: 1px solid;
    border-radius: 0.5rem;
  }

  .card .value {
    font-size: 1.25rem;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }

  .card.big {
    flex: none;
    min-inline-size: 72px;
    min-block-size: 96px;
    border-width: 2px;
  }

  .card.big .value {
    font-size: 2.25rem;
    line-height: 1.1;
  }

  .card.big .label {
    font-size: 0.75rem;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  table {
    inline-size: 100%;
    border-collapse: collapse;
  }

  caption {
    padding-block-end: 0.25rem;
    font-weight: 700;
    text-align: start;
  }

  th,
  td {
    padding: 0.375rem 0.5rem;
    border-block-end: 1px solid;
    text-align: start;
    vertical-align: middle;
    font-weight: 400;
  }

  thead th {
    font-size: 0.875rem;
    font-weight: 700;
  }

  .num {
    text-align: end;
    font-variant-numeric: tabular-nums;
  }

  .who {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.125rem 0.375rem;
  }

  /* The icon stays beside its words when they wrap on a narrow screen. */
  .status {
    display: inline-flex;
    align-items: flex-start;
    gap: 0.375rem;
  }

  .status :global(svg) {
    margin-block-start: 0.25em;
  }

  .name {
    font-weight: 700;
    overflow-wrap: anywhere;
  }

  .first {
    display: block;
  }

  .chip {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    padding: 0 0.5rem;
    border: 1px solid;
    border-radius: 999px;
    font-size: 0.875rem;
    font-weight: 700;
  }

  .sides {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem 1.5rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .hand {
    display: grid;
    gap: 0.5rem;
  }

  fieldset {
    min-inline-size: 0;
    margin: 0;
    padding: 0;
    border: 0;
  }

  legend {
    padding: 0;
    padding-block-end: 0.375rem;
    font-weight: 700;
  }

  .cards {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  /* The radio button fills its card: the whole card is the target, and the browser's own keyboard
     handling (Tab into the group, arrows inside it) stays as it is. */
  label.card {
    cursor: pointer;
  }

  label.card input {
    position: absolute;
    inset: 0;
    inline-size: 100%;
    block-size: 100%;
    margin: 0;
    opacity: 0;
    cursor: pointer;
  }

  /* The chosen card is told by a heavier edge, a lift and its word, not by a colour. */
  .tag {
    font-size: 0.6875rem;
    font-weight: 700;
    line-height: 1.2;
  }

  .tag.pick {
    visibility: hidden;
  }

  label.card:has(input:checked) {
    border-width: 3px;
    padding: calc(0.25rem - 2px);
    transform: translateY(-4px);
  }

  label.card:has(input:checked) .tag.pick {
    visibility: visible;
  }

  label.card:has(input:focus-visible) {
    outline: 3px solid;
    outline-offset: 2px;
  }

  .card.still {
    border-style: dashed;
  }

  .send {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem 0.75rem;
  }

  button {
    min-block-size: 48px;
    min-inline-size: 48px;
    padding: 0.5rem 1.25rem;
    font: inherit;
    font-weight: 700;
  }

  .problem {
    padding: 0.375rem 0.5rem;
    border: 1px solid;
    border-inline-start-width: 4px;
    border-radius: 0.25rem;
    font-weight: 700;
  }

  .watching {
    font-weight: 700;
  }

  .rounds {
    display: grid;
    gap: 0.5rem;
  }

  summary {
    display: flex;
    align-items: center;
    min-block-size: 48px;
    font-weight: 700;
    cursor: pointer;
  }

  summary::before {
    content: '+';
    inline-size: 1.25rem;
  }

  details[open] summary::before {
    content: '−';
  }

  .scroll {
    overflow-x: auto;
  }

  .scroll th,
  .scroll td {
    white-space: nowrap;
  }

  /* Movement only where the device does not ask for less of it. */
  @media (prefers-reduced-motion: no-preference) {
    label.card {
      transition: transform 120ms ease-out;
    }
  }
</style>
