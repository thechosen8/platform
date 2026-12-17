// T024: the refbid board, rendered to markup from views the game's own rules made (spec 004 FR-030;
// RULES.md R16). What is read: names and words, the controls and whether a keyboard reaches them, and
// that a viewer is shown nothing its view does not hold.
import { CARDS, refbid } from '@chosen8/refbid-rules';
import type { RefbidState } from '@chosen8/refbid-rules';
import { attrs, elements, html, keyboardFaults, openingTag, text } from '@chosen8/ui-kit/testing';
import { describe, expect, it } from 'vitest';
import Board from '../src/Board.svelte';
import source from '../src/Board.svelte?raw';
import { asView, bidOfMine, describeRound, matched, previewBid, refusalText, roundStatus, sideScores } from '../src/board.ts';
import { NAMES, bidNext, people, props, sealedRound, start, viewOf } from './tables.ts';

const board = (state: RefbidState, viewer: number | 'spectator', change: Parameters<typeof props>[2] = {}): string => html(Board, props(state, viewer, change));
const row = (markup: string, seat: number): string => elements(elements(markup, 'table', /data-testid="refbid-seats"/)[0]!, 'tr', new RegExp(`data-seat="${seat}"`))[0]!;
/** The cards the markup shows as the viewer's hand. */
const cardsShown = (markup: string): number[] => attrs(markup, 'data-card').map(Number);

describe('the board for a seat, sealed variant', () => {
  const state = start(4, 'sealed');

  it('shows the round, the prize and how many prizes are still face down', () => {
    const markup = board(state, 0);
    const view = viewOf(state, 0);
    expect(text(markup)).toContain(`Round 1 of ${CARDS}`);
    expect(text(markup)).toContain(`This round's prize is ${view.prize}.`);
    expect(text(markup)).toContain('12 more prizes are face down.');
    expect(text(markup)).toContain('Sealed bids: everyone bids at once');
  });

  it('offers the seat\'s own hand as one group of radio buttons with a submit button, in a form', () => {
    const markup = board(state, 0);
    const [form] = elements(markup, 'form');
    expect(form).toBeDefined();
    const inputs = elements(form!, 'input');
    expect(inputs.map((input) => attrs(input, 'value')[0])).toEqual(Array.from({ length: CARDS }, (_, index) => String(index + 1)));
    for (const input of inputs) {
      expect(openingTag(input)).toContain('type="radio"');
      expect(attrs(input, 'name')).toEqual(['bid']);   // one group: one tab stop, arrow keys inside it
    }
    expect(text(elements(form!, 'legend')[0]!)).toBe('Your hand: choose a card to bid');
    const buttons = elements(form!, 'button');
    expect(buttons.map((button) => [attrs(button, 'type')[0], text(button)])).toEqual([['submit', 'Place bid']]);
  });

  it('every action can be reached and pressed by keyboard (FR-030)', () => {
    const markup = board(state, 0);
    const controls = [...elements(markup, 'input'), ...elements(markup, 'button'), ...elements(markup, 'summary')];
    expect(controls.length).toBe(CARDS + 1);
    for (const control of controls) expect(keyboardFaults(control), openingTag(control)).toEqual([]);
    // Nothing acts on a click alone: no handler sits on an element a keyboard cannot reach.
    expect(markup).not.toMatch(/<(div|span|li|td|p)\b[^>]*\srole="button"/);
    // The bid goes out by the form's submit, which Enter triggers from any card.
    expect(elements(markup, 'form')).toHaveLength(1);
    expect(elements(elements(markup, 'form')[0]!, 'button', /type="submit"/)).toHaveLength(1);
  });

  it('shows the bid the server holds for this seat, and lets it be changed', () => {
    const markup = board(state, 0, { mine: { bid: 7 }, locked: [0] });
    expect(text(elements(markup, 'legend')[0]!)).toBe('Your hand: your bid is 7; choose another card to change it');
    const [card] = elements(markup, 'label', /data-card="7"/);
    expect(openingTag(elements(card!, 'input')[0]!)).toMatch(/\schecked/);
    expect(text(card!)).toBe('7 your bid');
    expect(elements(markup, 'input').filter((input) => /\schecked/.test(openingTag(input)))).toHaveLength(1);
    expect(text(elements(markup, 'button', /type="submit"/)[0]!)).toBe('Keep bid: 7');
  });

  it('says who has placed a bid, from what the host told, and never which card', () => {
    const markup = board(state, 0, { locked: [1, 3] });
    expect(text(row(markup, 1))).toContain('Bid placed, face down');
    expect(text(row(markup, 3))).toContain('Bid placed, face down');
    expect(text(row(markup, 0))).toContain('Choosing');
    expect(text(row(markup, 2))).toContain('Choosing');
    expect(attrs(row(markup, 1), 'data-icon')).toContain('check');
  });

  it('says that a bid is on its way, and shows what the server refused in the game\'s own words', () => {
    expect(text(board(state, 0, { pending: true }))).toContain('Sending your bid…');
    const refused = board(state, 0, { refusal: { code: 'ILLEGAL', reason: 'CARD_PLAYED' } });
    const [problem] = elements(refused, 'p', /data-problem="refusal"/);
    expect(openingTag(problem!)).toContain('role="alert"');
    expect(text(problem!)).toBe('You have already bid that card.');
    expect(text(elements(board(state, 0, { refusal: { code: 'STALE_STEP' } }), 'p', /data-problem="refusal"/)[0]!)).toBe('Your bid was not taken.');
  });

  it('shows the hand without anything to press when the seat cannot act', () => {
    const markup = board(state, 0, { canAct: false, mine: { bid: 5 } });
    expect(elements(markup, 'form')).toHaveLength(0);
    expect(elements(markup, 'input')).toHaveLength(0);
    expect(elements(markup, 'button')).toHaveLength(0);
    expect(cardsShown(markup)).toEqual(viewOf(state, 0).hand);
    expect(text(markup)).toContain('Your bid this round is 5, face down until the reveal.');
  });
});

describe('who is told apart how (FR-005, FR-030)', () => {
  for (const variant of ['sealed', 'sequential'] as const) {
    for (let seats = 2; seats <= 8; seats++) {
      it(`${variant}, ${seats} seats: every seat has its name and a symbol of its own, for a seat's view and the spectator's`, () => {
        const state = start(seats, variant);
        for (const viewer of [0, seats - 1, 'spectator'] as const) {
          const markup = board(state, viewer);
          const rows = elements(elements(markup, 'tbody')[0]!, 'tr');
          expect(rows).toHaveLength(seats);
          expect(rows.map((entry) => text(elements(entry, 'span', /class="name/)[0]!))).toEqual(NAMES.slice(0, seats));
          const symbols = rows.map((entry) => attrs(entry, 'data-symbol')[0]);
          expect(new Set(symbols).size).toBe(seats);
          expect(rows.map((entry) => text(elements(entry, 'td')[1]!))).toEqual(Array.from({ length: seats }, () => String(CARDS)));
        }
      });
    }
  }

  it('marks a bot by the word "Bot" and an icon, and the viewer\'s own seat by "You"', () => {
    const markup = board(start(3, 'sealed'), 2);
    expect(text(row(markup, 1))).toMatch(/\bBot\b/);
    expect(attrs(row(markup, 1), 'data-icon')).toContain('bot');
    expect(text(row(markup, 0))).not.toMatch(/\bBot\b/);
    expect(text(row(markup, 2))).toContain('You');
    expect(text(row(markup, 0))).not.toContain('You');
  });

  it('shows each seat\'s team and each side\'s score in a team match', () => {
    const teams = [0, 1, 0, 1];
    const state = sealedRound(start(4, 'sealed', teams), [13, 2, 5, 9]);
    const markup = board(state, 0);
    const view = viewOf(state, 0);
    expect(text(row(markup, 0))).toContain('Team 1');
    expect(text(row(markup, 1))).toContain('Team 2');
    const sides = elements(markup, 'li', /data-team=/).map((side) => text(side));
    expect(sides).toEqual([`Team 1: ${view.scores[0]! + view.scores[2]!} (ada, bryn)`, `Team 2: ${view.scores[1]! + view.scores[3]!} (Careful bidder, cato)`]);
  });
});

describe('the board for a spectator', () => {
  it('shows no hand and nothing to bid with, and says that the viewer watches', () => {
    for (const variant of ['sealed', 'sequential'] as const) {
      const state = start(4, variant);
      const markup = board(state, 'spectator', { canAct: true });   // even told it may act, there is no hand to act with
      expect(viewOf(state, 'spectator').hand).toBeNull();
      expect(elements(markup, 'form')).toHaveLength(0);
      expect(elements(markup, 'input')).toHaveLength(0);
      expect(elements(markup, 'button')).toHaveLength(0);
      expect(cardsShown(markup)).toEqual([]);
      expect(text(elements(markup, 'p', /data-mark="spectator-board"/)[0]!)).toBe('You are watching. Hands and face-down bids stay hidden until the reveal.');
      expect(attrs(markup, 'data-viewer')).toEqual(['spectator']);
    }
  });

  it('still shows the table: scores, cards in hand and who has bid', () => {
    const state = bidNext(start(3, 'sequential'), 4);
    const markup = board(state, 'spectator');
    const bidder = viewOf(state, 'spectator').firstBidder!;
    expect(text(row(markup, bidder))).toContain('Bid placed, face down');
    expect(text(elements(row(markup, bidder), 'td')[1]!)).toBe(String(CARDS - 1));
  });
});

describe('the board in the sequential variant', () => {
  const opening = start(3, 'sequential');
  const first = viewOf(opening, 0).firstBidder!;
  const second = (first + 1) % 3;
  const third = (first + 2) % 3;

  it('gives the form to the seat whose turn it is and to no other', () => {
    expect(elements(board(opening, first), 'form')).toHaveLength(1);
    const waiting = board(opening, second);
    expect(elements(waiting, 'form')).toHaveLength(0);
    expect(elements(waiting, 'button')).toHaveLength(0);
    expect(text(waiting)).toContain(`It is ${NAMES[first]}'s turn to bid.`);
    expect(cardsShown(waiting)).toEqual(viewOf(opening, second).hand);
  });

  it('says whose turn it is, who is the first bidder and who waits', () => {
    const markup = board(opening, second);
    expect(text(row(markup, first))).toContain('Bidding now');
    expect(text(row(markup, first))).toContain('first bidder');
    expect(text(row(markup, second))).toContain('Waiting for its turn');
    expect(text(row(markup, third))).not.toContain('first bidder');
    expect(text(markup)).toContain('Bids in turn: one seat at a time, face down, and a bid is final.');
  });

  it('shows a seat its own face-down bid, and the others only that it has bid', () => {
    const after = bidNext(opening, 11);
    const own = board(after, first);
    expect(attrs(own, 'data-own-bid')).toEqual(['11']);
    expect(text(own)).toContain('Your bid this round is 11, face down until the reveal.');
    expect(cardsShown(own)).not.toContain(11);
    expect(elements(own, 'form')).toHaveLength(0);

    for (const viewer of [second, third, 'spectator'] as const) {
      const other = board(after, viewer);
      expect(attrs(other, 'data-own-bid')).toEqual([]);
      expect(text(row(other, first))).toContain('Bid placed, face down');
      expect(text(elements(row(other, first), 'td')[1]!)).toBe('12');
      expect(text(other)).not.toContain('bid 11');
    }
    expect(elements(board(after, second), 'form')).toHaveLength(1);
  });
});

describe('finished rounds', () => {
  it('says the last round in a sentence, politely announced, and lists every round with who won and whose bids matched', () => {
    let state = start(4, 'sealed');
    const prize = viewOf(state, 0).prize!;
    state = sealedRound(state, [9, 9, 4, 2]);
    const markup = board(state, 2);
    const [last] = elements(markup, 'p', /data-testid="refbid-last-round"/);
    expect(openingTag(last!)).toContain('aria-live="polite"');
    expect(text(last!)).toBe(`Round 1, prize ${prize}: ada bid 9, Careful bidder bid 9, bryn bid 4, cato bid 2. bryn wins ${prize} with the highest bid that nobody matched.`);

    const [details] = elements(markup, 'details');
    expect(text(elements(details!, 'summary')[0]!)).toBe('All finished rounds (1)');
    const cells = elements(elements(details!, 'tbody')[0]!, 'td').map((cell) => text(cell));
    expect(cells).toEqual([String(prize), '9 matched', '9 matched', '4 won', '2', 'bryn']);
    // The table scrolls sideways on a phone, and a keyboard can scroll it.
    expect(openingTag(elements(details!, 'div', /role="region"/)[0]!)).toContain('tabindex="0"');
    expect(text(markup)).toContain(`Round 2 of ${CARDS}`);
    expect(text(row(markup, 2))).toContain(String(prize));
  });

  it('says so when every bid was matched and nobody wins', () => {
    const state = sealedRound(start(2, 'sealed'), [6, 6]);
    expect(text(board(state, 0))).toContain('Every bid was matched by another, so nobody wins the prize.');
    expect(text(elements(elements(board(state, 0), 'details')[0]!, 'tbody')[0]!)).toContain('Nobody');
  });

  it('shows the end of the match: no prize, no hand to bid from', () => {
    let state = start(2, 'sealed');
    for (let card = 1; card <= CARDS; card++) state = sealedRound(state, [card, CARDS + 1 - card]);
    expect(viewOf(state, 0).over).toBe(true);
    const markup = board(state, 0, { canAct: false });
    expect(text(markup)).toContain('All thirteen rounds are played');
    expect(elements(markup, 'form')).toHaveLength(0);
    expect(attrs(markup, 'data-prize')).toEqual([]);
    expect(text(row(markup, 0))).toContain('Done');
    expect(text(elements(markup, 'summary')[0]!)).toBe(`All finished rounds (${CARDS})`);
  });
});

describe('what a viewer is never shown (R16)', () => {
  it('a seat\'s board holds its own cards and no other seat\'s hand or face-down bid', () => {
    let state = start(4, 'sequential');
    state = bidNext(state, 13);
    state = bidNext(state, 12);
    const bidders = [viewOf(state, 0).firstBidder!, (viewOf(state, 0).firstBidder! + 1) % 4];
    for (let seat = 0; seat < 4; seat++) {
      const markup = board(state, seat);
      expect(cardsShown(markup)).toEqual(viewOf(state, seat).hand);
      const own = attrs(markup, 'data-own-bid');
      expect(own).toEqual(bidders.includes(seat) ? [String(viewOf(state, seat).ownBid)] : []);
      // A seat that has not bid 13 or 12 itself sees neither as a bid anywhere.
      if (!bidders.includes(seat)) expect(text(markup)).not.toMatch(/bid (this round )?is 1[23]/);
    }
  });

  it('a view that is not a refbid view shows no board', () => {
    expect(text(html(Board, props(start(2, 'sealed'), 0, { view: { fixture: 'not a view' } })))).toBe('The board cannot be shown yet.');
    expect(asView(null)).toBeNull();
    expect(asView({ teams: [], scores: [], handSizes: [], hasBid: [], rounds: [], options: null, hand: null })).toBeNull();
    expect(asView(viewOf(start(2, 'sealed'), 'spectator'))).not.toBeNull();
  });
});

describe('the board\'s helpers', () => {
  it('previews a bid with the game\'s own validate, on the seat\'s own view', () => {
    const state = sealedRound(start(2, 'sealed'), [3, 8]);
    const view = viewOf(state, 0);
    expect(previewBid(view, 0, 4)).toEqual({ ok: true });
    expect(previewBid(view, 0, 3)).toEqual({ ok: false, text: 'You have already bid that card.' });
    expect(previewBid(view, 0, 14)).toEqual({ ok: false, text: 'Bid cards run from 1 to 13.' });
    expect(previewBid(view, 1, 4)).toEqual({ ok: false, text: 'You hold no seat in this match.' });
    expect(previewBid(view, 0, 4)).toEqual(refbid.validate(view, 0, { bid: 4 }));

    const turns = start(3, 'sequential');
    const notFirst = (viewOf(turns, 0).firstBidder! + 1) % 3;
    expect(previewBid(viewOf(turns, notFirst), notFirst, 4)).toEqual({ ok: false, text: 'It is not your turn to bid.' });
    expect(refusalText('SOMETHING_NEW')).toBe('That bid is not allowed.');
  });

  it('reads the status of a seat, a submission, matched bids and the sides', () => {
    const sealed = viewOf(start(3, 'sealed'), 0);
    expect([0, 1, 2].map((seat) => roundStatus(sealed, seat, [1]))).toEqual(['choosing', 'bid', 'choosing']);
    expect(bidOfMine({ bid: 7 })).toBe(7);
    expect([null, {}, { bid: '7' }, { bid: 1.5 }, 'x'].map(bidOfMine)).toEqual([null, null, null, null, null]);
    const round = { prize: 5, bids: [9, 9, 4], winner: 2 };
    expect([0, 1, 2].map((seat) => matched(round, seat))).toEqual([true, true, false]);
    expect(describeRound({ prize: 5, bids: [6, 6], winner: null }, 3, (seat) => `s${seat}`)).toBe('Round 3, prize 5: s0 bid 6, s1 bid 6. Every bid was matched by another, so nobody wins the prize.');
    expect(sideScores(sealed)).toBeNull();
    const teams = viewOf(sealedRound(start(4, 'sealed', [0, 0, 1, 1]), [1, 2, 3, 4]), 'spectator');
    expect(sideScores(teams)?.map((side) => [side.team, side.seats])).toEqual([[0, [0, 1]], [1, [2, 3]]]);
    expect(sideScores(teams)!.reduce((sum, side) => sum + side.score, 0)).toBe(teams.scores.reduce((sum, score) => sum + score, 0));
  });
});

describe('the board\'s styles (FR-030)', () => {
  const css = /<style>([\s\S]*)<\/style>/.exec(source)?.[1] ?? '';
  /** The style sheet without the block that applies only when the device does not ask for less motion. */
  const always = css.replace(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n {2}\}\n/g, '');

  it('moves nothing when the device asks for reduced motion: every transition and animation sits behind the media query', () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: no-preference\)/);
    expect(css).toMatch(/transition:/);
    expect(always).not.toMatch(/transition|animation|@keyframes/);
    expect(source).not.toMatch(/\.animate\(|svelte\/(transition|animate|motion)/);
  });

  it('gives every target at least 44 px each way: the cards, the button and the summary', () => {
    const sizes = (selector: string, property: string): number => {
      const block = new RegExp(`\\n {2}${selector.replace(/[.[\]]/g, '\\$&')} \\{([^}]*)\\}`).exec(css)?.[1] ?? '';
      return Number(new RegExp(`${property}: (\\d+)px`).exec(block)?.[1] ?? 0);
    };
    expect(sizes('.card', 'min-inline-size')).toBeGreaterThanOrEqual(44);
    expect(sizes('.card', 'min-block-size')).toBeGreaterThanOrEqual(44);
    expect(sizes('button', 'min-inline-size')).toBeGreaterThanOrEqual(44);
    expect(sizes('button', 'min-block-size')).toBeGreaterThanOrEqual(44);
    expect(sizes('summary', 'min-block-size')).toBeGreaterThanOrEqual(44);
    // The radio button fills its card, so the whole card is the target.
    expect(css).toMatch(/label\.card input \{[^}]*inset: 0;[^}]*inline-size: 100%;[^}]*block-size: 100%;/);
  });

  it('tells the chosen card by its edge and its word, and the focused one by an outline', () => {
    expect(css).toMatch(/label\.card:has\(input:checked\) \{[^}]*border-width: 3px/);
    expect(css).toMatch(/label\.card:has\(input:focus-visible\) \{[^}]*outline: 3px solid/);
    expect(always).not.toMatch(/(^|[\s;{])(background(-color)?|color): /);
  });
});

describe('names on the board', () => {
  it('shows a name as text, whatever it holds: in the table, in the last round and in every finished round', () => {
    const HOSTILE = '<img src=x onerror="alert(1)"><b>bold</b>&amp;"quoted"';
    const played = sealedRound(sealedRound(start(3, 'sealed'), [1, 2, 3]), [4, 4, 5]);
    const named = people(3, 0).map((person) => (person.seat === 0 ? person : { ...person, name: HOSTILE }));
    for (const viewer of [0, 'spectator'] as const) {
      const markup = board(played, viewer, { people: viewer === 0 ? named : named.map((person) => ({ ...person, you: false })) });
      expect(elements(markup, 'img')).toHaveLength(0);
      expect(elements(markup, 'b')).toHaveLength(0);
      expect(markup).not.toContain('<img');
      for (const tag of markup.match(/<[a-z][^>]*>/g) ?? []) expect(tag).not.toContain('onerror');
      // It is there, as text: in the seats' table and in the sentence about each round.
      expect(markup.split('&lt;img src=x onerror=').length - 1).toBeGreaterThanOrEqual(6);
      expect(markup).toContain('&lt;b>bold&lt;/b>&amp;amp;');
    }
    expect(source).not.toContain('{@html');
  });
});
