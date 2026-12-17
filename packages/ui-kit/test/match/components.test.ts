// T026, T032, T043, T060: the parts of the match page, rendered to markup and read as a reader gets
// them: names, words, roles and controls. Colour is never what a test looks for, because colour is
// never what tells a reader anything here (spec FR-005, FR-030).
import { QUICK_PHRASES } from '@chosen8/protocol';
import type { DecisionInfo, SeatInfo } from '@chosen8/protocol';
import { describe, expect, it } from 'vitest';
import ChatPanel from '../../src/match/ChatPanel.svelte';
import chatPanelSource from '../../src/match/ChatPanel.svelte?raw';
import Clock from '../../src/match/Clock.svelte';
import FinalRanking from '../../src/match/FinalRanking.svelte';
import Lobby from '../../src/match/Lobby.svelte';
import SeatBar from '../../src/match/SeatBar.svelte';
import seatBarSource from '../../src/match/SeatBar.svelte?raw';
import SeatControls from '../../src/match/SeatControls.svelte';
import seatControlsSource from '../../src/match/SeatControls.svelte?raw';
import { takeFocus } from '../../src/match/focus.ts';
import TwoLobbies from './TwoLobbies.svelte';
import { ordinal, placementsOf, rankingRows } from '../../src/match/ranking.ts';
import { SEAT_MARKS, peopleOf, standingOf } from '../../src/match/seats.ts';
import type { SeatPerson } from '../../src/match/seats.ts';
import type { ChatLine } from '../../src/match/socket.ts';
import { PHRASE_TEXT, refusalText } from '../../src/match/text.ts';
import { SOCKET_ERROR_CODES } from '@chosen8/protocol';
import { HOST, SERVER_NOW, SPECTATOR, lobbyState, matchSync } from './fakes.ts';
import { attrs, elements, html, keyboardFaults, openingTag, text } from '../../src/testing/html.ts';

const NOW = SERVER_NOW;
const noop = (): void => undefined;

/** A name that would be an element, an attribute and an entity if it were ever put on the page as markup. */
const HOSTILE = '<img src=x onerror="alert(1)"><b>bold</b>&amp;"quoted"';
/** The name is on the page as text: no element of it exists, and its brackets are written as entities. */
function expectEscaped(markup: string): void {
  expect(elements(markup, 'img')).toHaveLength(0);
  expect(elements(markup, 'b')).toHaveLength(0);
  expect(markup).not.toContain('<img');
  expect(markup).toContain('&lt;img src=x onerror=');
  expect(markup).toContain('&lt;b>bold&lt;/b>&amp;amp;');
}

const PEOPLE: SeatPerson[] = [
  { seat: 0, name: 'ada', bot: false, team: null, you: true },
  { seat: 1, name: 'Careful bidder', bot: true, team: null, you: false },
  { seat: 2, name: 'bryn', bot: false, team: null, you: false },
  { seat: 3, name: 'cato', bot: false, team: null, you: false },
];

const SEATS: SeatInfo[] = [
  { seat: 0, controller: 'human', connected: true, left: null },
  { seat: 1, controller: 'bot', connected: true, left: null },
  { seat: 2, controller: 'autopilot', connected: false, left: null },
  { seat: 3, controller: 'bot', connected: false, left: 'forfeited' },
];

const DECISION: DecisionInfo = {
  seats: [0, 1, 2, 3],
  resolveWhen: 'all',
  revisable: true,
  step: 4,
  openedAt: NOW - 5_000,
  clocks: [0, 1, 2, 3].map((seat) => ({ seat, turnEndsAt: NOW + 25_000, dueAt: NOW + 85_000 })),
};

function seatBar(change: Partial<{ people: SeatPerson[]; seats: SeatInfo[]; decision: DecisionInfo | null; locked: number[]; timedOut: number[]; now: number }> = {}): string {
  return html(SeatBar, { people: PEOPLE, seats: SEATS, decision: DECISION, locked: [], timedOut: [], now: NOW, ...change });
}

/** The list item of one seat. */
function seatItem(markup: string, seat: number): string {
  const [item] = elements(markup, 'li', new RegExp(`data-seat="${seat}"`));
  expect(item, `seat ${seat}`).toBeDefined();
  return item!;
}

describe('seat marks', () => {
  it('gives each of the eight seats a shape and a colour of its own', () => {
    expect(SEAT_MARKS).toHaveLength(8);
    expect(new Set(SEAT_MARKS.map((mark) => mark.path)).size).toBe(8);
    expect(new Set(SEAT_MARKS.map((mark) => mark.name)).size).toBe(8);
    expect(new Set(SEAT_MARKS.map((mark) => mark.colour)).size).toBe(8);
  });

  it('names the people of a match from its players, and marks this connection\'s own seat', () => {
    const picture = matchSync();
    expect(peopleOf(picture.players, HOST).map((person) => [person.seat, person.name, person.bot, person.you])).toEqual([
      [0, 'ada', false, true], [1, 'Careful bidder', true, false], [2, 'bryn', false, false],
    ]);
    expect(peopleOf(picture.players, SPECTATOR).some((person) => person.you)).toBe(false);
  });
});

describe('SeatBar (T026, T043)', () => {
  it('names every seat, with its number for a screen reader and a symbol no other seat has', () => {
    const markup = seatBar();
    expect(elements(markup, 'ul')[0]).toContain('aria-label="Seats"');
    PEOPLE.forEach((person) => {
      const item = seatItem(markup, person.seat);
      expect(text(item)).toContain(`Seat ${person.seat + 1}: ${person.name}`);
    });
    const symbols = PEOPLE.map((person) => attrs(seatItem(markup, person.seat), 'data-symbol')[0]);
    expect(new Set(symbols).size).toBe(PEOPLE.length);
    expect(symbols).toEqual(['Circle', 'Square', 'Triangle', 'Diamond']);
  });

  it('shows a name as text, whatever it holds', () => {
    const people = PEOPLE.map((person) => (person.seat === 1 || person.seat === 2 ? { ...person, name: HOSTILE } : person));
    const markup = html(SeatBar, { people, seats: SEATS, decision: DECISION, locked: [], timedOut: [], now: NOW });
    expectEscaped(markup);
    expect(seatBarSource).not.toContain('{@html');
  });

  it('is a short list on a phone: one line a seat under 40rem, with nothing dropped for a screen reader', () => {
    const [, compact] = seatBarSource.split('@media (max-width: 40rem)');
    expect(compact).toBeDefined();
    const rules = compact!.replace(/\s+/g, ' ');
    // One column, and each seat's parts side by side.
    expect(rules).toMatch(/\.seat-bar \{[^}]*grid-template-columns: minmax\(0, 1fr\)/);
    expect(rules).toMatch(/\.seat \{[^}]*display: flex/);
    // What goes out of sight is clipped, never `display: none`: a screen reader still reads it.
    expect(rules).toMatch(/\.detail, \.answer\.timed \{[^}]*clip-path: inset\(50%\)/);
    expect(seatBarSource).not.toMatch(/display:\s*none/);
    // "To answer" is only taken out of sight for a seat whose clock is shown beside it.
    const markup = seatBar();
    const open = elements(markup, 'span', /data-answer="open"/);
    expect(open.length).toBeGreaterThan(0);
    for (const item of elements(markup, 'li')) {
      const timed = elements(item, 'span', /data-answer="open"/).some((mark) => /class="[^"]*\btimed\b/.test(openingTag(mark)));
      if (timed) expect(text(item)).toMatch(/Turn|bank|time is up/i);
    }
  });

  it('marks a bot by the word "Bot" and an icon, and no player by either (FR-005)', () => {
    const markup = seatBar();
    const bot = seatItem(markup, 1);
    expect(text(bot)).toMatch(/\bBot\b/);
    expect(attrs(bot, 'data-icon')).toContain('bot');
    const player = seatItem(markup, 0);
    expect(text(player)).not.toMatch(/\bBot\b/);
    expect(attrs(player, 'data-icon')).not.toContain('bot');
  });

  it('says each seat\'s state in a word with an icon: playing, bot, autopilot, left', () => {
    const markup = seatBar();
    const expected = [
      [0, 'playing', 'Playing', 'person'],
      [1, 'bot', 'Bot', 'bot'],
      [2, 'autopilot', 'Autopilot', 'autopilot'],
      [3, 'left', 'Left', 'left'],
    ] as const;
    for (const [seat, state, word, icon] of expected) {
      const item = seatItem(markup, seat);
      expect(openingTag(item)).toContain(`data-state="${state}"`);
      const [chip] = elements(item, 'span', /data-standing=/);
      expect(text(chip!)).toBe(word);
      expect(attrs(chip!, 'data-icon')).toEqual([icon]);
    }
    expect(text(seatItem(markup, 3))).toContain('away too long; a bot plays this seat');
    expect(text(seatItem(markup, 0))).toContain('You');
  });

  it('says how a seat was left, and that a disconnected player is not connected', () => {
    const person = PEOPLE[2]!;
    expect(standingOf(person, { seat: 2, controller: 'bot', connected: false, left: 'resigned' })).toMatchObject({ state: 'left', detail: 'resigned; a bot plays this seat' });
    expect(standingOf(person, { seat: 2, controller: 'bot', connected: false, left: 'noShow' })).toMatchObject({ state: 'left', detail: 'did not start; a bot plays this seat' });
    expect(standingOf(person, { seat: 2, controller: 'human', connected: false, left: null })).toMatchObject({ state: 'playing', detail: 'not connected' });
    expect(standingOf(person, undefined).state).toBe('playing');
  });

  it('shows who has answered the open decision, in words, and nothing of what they answered', () => {
    const markup = seatBar({ locked: [1, 3] });
    expect(text(seatItem(markup, 1))).toContain('Answered');
    expect(text(seatItem(markup, 3))).toContain('Answered');
    expect(text(seatItem(markup, 0))).toContain('To answer');
    expect(text(seatItem(markup, 0))).not.toContain('Answered');
    expect(attrs(seatItem(markup, 1), 'data-icon')).toContain('check');
  });

  it('shows no answer mark for a seat the decision does not ask', () => {
    const markup = seatBar({ decision: { ...DECISION, seats: [2], clocks: DECISION.clocks.filter((clock) => clock.seat === 2) } });
    expect(text(seatItem(markup, 2))).toContain('To answer');
    expect(text(seatItem(markup, 0))).not.toContain('To answer');
    expect(elements(seatItem(markup, 0), 'span', /role="timer"/)).toHaveLength(0);
  });

  it('shows turn time and bank for each seat still to answer, and no clock for one that has answered (T032)', () => {
    const markup = seatBar({ locked: [1] });
    const [clock] = elements(seatItem(markup, 0), 'span', /role="timer"/);
    expect(text(clock!)).toBe('Turn 0:25 Bank 1:00');
    expect(openingTag(clock!)).toContain('aria-label="Turn time 25 seconds, bank 1 minute"');
    expect(elements(seatItem(markup, 1), 'span', /role="timer"/)).toHaveLength(0);
  });

  it('marks a seat named in timedOut with the words "Timed out" and an icon', () => {
    const markup = seatBar({ timedOut: [2] });
    const [mark] = elements(seatItem(markup, 2), 'span', /data-mark="timed-out"/);
    expect(text(mark!)).toBe('Timed out');
    expect(attrs(mark!, 'data-icon')).toEqual(['timeout']);
    expect(text(seatItem(markup, 0))).not.toContain('Timed out');

    // Also between decisions, when no clock runs.
    const between = seatBar({ decision: null, timedOut: [2] });
    expect(text(seatItem(between, 2))).toContain('Timed out');
  });
});

describe('Clock (T032)', () => {
  const clock = (props: { now: number; turnEndsAt?: number; dueAt?: number; startsAt?: number; timedOut?: boolean }): string => html(Clock, props);

  it('counts the turn time down first, then the bank, and says in words which one is running', () => {
    const deadlines = { turnEndsAt: NOW + 30_000, dueAt: NOW + 90_000 };
    expect(text(clock({ now: NOW, ...deadlines }))).toBe('Turn 0:30 Bank 1:00');
    expect(text(clock({ now: NOW + 29_500, ...deadlines }))).toBe('Turn 0:01 Bank 1:00');
    expect(text(clock({ now: NOW + 45_000, ...deadlines }))).toBe('Turn 0:00 Bank 0:45 using the bank');
    expect(text(clock({ now: NOW + 90_000, ...deadlines }))).toBe('Turn 0:00 Bank 0:00 time is up');
    expect(text(clock({ now: NOW + 99_000, ...deadlines }))).toBe('Turn 0:00 Bank 0:00 time is up');
  });

  it('shows the countdown before the start', () => {
    const markup = clock({ now: NOW, startsAt: NOW + 4_200 });
    expect(text(markup)).toBe('Starts in 0:05');
    expect(markup).toContain('role="timer"');
    expect(markup).toContain('aria-label="Starts in 5 seconds"');
    expect(text(clock({ now: NOW + 10_000, startsAt: NOW + 4_200 }))).toBe('Starts in 0:00');
  });

  it('shows nothing without a deadline, and only the mark for a seat that timed out', () => {
    expect(text(clock({ now: NOW }))).toBe('');
    expect(text(clock({ now: NOW, timedOut: true }))).toBe('Timed out');
  });
});

describe('FinalRanking (T026)', () => {
  const ranking = (placements: { seat: number; place: number }[]): string => html(FinalRanking, { placements, people: PEOPLE });
  /** Each row as [place cell, player cell]. */
  const rowsOf = (markup: string): string[][] => elements(elements(markup, 'tbody')[0]!, 'tr').map((row) => [text(elements(row, 'td')[0]!), text(elements(row, 'th')[0]!)]);

  it('lists the seats by place', () => {
    const markup = ranking([{ seat: 0, place: 3 }, { seat: 1, place: 1 }, { seat: 2, place: 4 }, { seat: 3, place: 2 }]);
    expect(text(elements(markup, 'caption')[0]!)).toBe('Final ranking');
    expect(rowsOf(markup)).toEqual([['1st', 'Careful bidder Bot'], ['2nd', 'cato'], ['3rd', 'ada You'], ['4th', 'bryn']]);
  });

  it('shows a tie as one shared place, and skips the places after it: 1, 2, 2, 4', () => {
    const markup = ranking([{ seat: 0, place: 2 }, { seat: 1, place: 4 }, { seat: 2, place: 1 }, { seat: 3, place: 2 }]);
    expect(rowsOf(markup)).toEqual([['1st', 'bryn'], ['2nd shared', 'ada You'], ['2nd shared', 'cato'], ['4th', 'Careful bidder Bot']]);
    expect(attrs(markup, 'data-place')).toEqual(['1', '2', '2', '4']);
  });

  it('shows a table where everyone shares first place', () => {
    const markup = ranking([0, 1, 2, 3].map((seat) => ({ seat, place: 1 })));
    expect(rowsOf(markup).map(([place]) => place)).toEqual(['1st shared', '1st shared', '1st shared', '1st shared']);
  });

  it('marks a bot by the word "Bot" in the ranking too', () => {
    const markup = ranking([{ seat: 0, place: 1 }, { seat: 1, place: 2 }, { seat: 2, place: 3 }, { seat: 3, place: 4 }]);
    const [botRow] = elements(markup, 'tr', /data-seat="1"/);
    expect(text(botRow!)).toMatch(/\bBot\b/);
    expect(attrs(botRow!, 'data-icon')).toContain('bot');
  });

  it('reads the places the server gave and ranks nothing itself', () => {
    expect(rankingRows([{ seat: 2, place: 2 }, { seat: 0, place: 2 }, { seat: 1, place: 1 }], PEOPLE).map((row) => [row.seat, row.place, row.placeText, row.shared])).toEqual([
      [1, 1, '1st', false], [0, 2, '2nd', true], [2, 2, '2nd', true],
    ]);
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '101st', '111th']);
  });

  it('takes an outcome only in the shape match.end gives', () => {
    expect(placementsOf({ placements: [{ seat: 0, place: 1 }], reason: 'complete' })).toEqual([{ seat: 0, place: 1 }]);
    for (const bad of [null, 'x', {}, { placements: [] }, { placements: [{ seat: 0 }] }, { placements: [{ seat: 0, place: 0 }] }, { placements: [{ seat: 0.5, place: 1 }] }, { placements: 'no' }]) {
      expect(placementsOf(bad)).toBeNull();
    }
  });
});

describe('FinalRanking: names', () => {
  it('shows a name as text, whatever it holds', () => {
    const people = PEOPLE.map((person) => (person.seat === 1 ? { ...person, name: HOSTILE } : person));
    const markup = html(FinalRanking, { placements: [{ seat: 1, place: 1 }, { seat: 0, place: 2 }], people });
    expectEscaped(markup);
  });
});

describe('ChatPanel (T060)', () => {
  const lines: ChatLine[] = [
    { key: 1, channel: 'players', from: { seat: 2, handle: 'bryn' }, phrase: 'gl', at: NOW },
    { key: 2, channel: 'spectators', from: { seat: null, handle: 'wren' }, phrase: 'wp', at: NOW + 1 },
    { key: 3, channel: 'players', from: { seat: 0, handle: 'ada' }, phrase: 'thanks', at: NOW + 2 },
  ];
  const panel = (change: Partial<{ channel: 'players' | 'spectators'; lines: ChatLine[]; slowDown: boolean; disabled: boolean }> = {}): string =>
    html(ChatPanel, { channel: 'players' as const, lines, onsend: noop, ...change });

  it('has one button for each quick phrase, holding the phrase\'s id and showing this client\'s own text', () => {
    const buttons = elements(panel(), 'button');
    expect(buttons.map((button) => attrs(button, 'data-phrase')[0])).toEqual([...QUICK_PHRASES]);
    expect(buttons.map((button) => text(button))).toEqual(['Good luck', 'Well played', 'One moment', 'Thanks', 'Oops']);
    expect(Object.keys(PHRASE_TEXT).sort()).toEqual([...QUICK_PHRASES].sort());
  });

  it('offers nothing to type into: no text field of any kind', () => {
    const markup = panel();
    expect(elements(markup, 'input')).toHaveLength(0);
    expect(elements(markup, 'textarea')).toHaveLength(0);
    expect(markup).not.toContain('contenteditable');
  });

  it('gives every line its own number, and keys the list by it, so a new line at the cap is a new element', () => {
    const full: ChatLine[] = Array.from({ length: 50 }, (_, index) => ({ key: index + 4, channel: 'players' as const, from: { seat: 2, handle: 'bryn' }, phrase: 'gl' as const, at: NOW + index }));
    const before = attrs(panel({ lines: full }), 'data-line');
    const after = attrs(panel({ lines: [...full.slice(1), { ...full[0]!, key: 54 }] }), 'data-line');
    expect(before).toEqual(full.map((line) => String(line.key)));
    expect(after).toEqual([...before.slice(1), '54']);
    // The markup cannot show how the list is keyed; the source can.
    expect(chatPanelSource).toMatch(/\{#each shown as line \(line\.key\)\}/);
    expect(chatPanelSource).not.toMatch(/\(index\)\}/);
  });

  it('shows a handle as text, whatever it holds: markup in a name is never markup on the page', () => {
    const markup = panel({ lines: [{ key: 1, channel: 'players', from: { seat: 1, handle: HOSTILE }, phrase: 'gl', at: NOW }] });
    expectEscaped(markup);
    expect(text(elements(markup, 'ol')[0]!)).toContain('Good luck');
    expect(chatPanelSource).not.toContain('{@html');
  });

  it('works by keyboard: every phrase is a native button in the tab order', () => {
    for (const button of elements(panel(), 'button')) {
      expect(openingTag(button)).toContain('type="button"');
      expect(keyboardFaults(button)).toEqual([]);
    }
  });

  it('shows the lines of its own channel only, each with who said it and the phrase\'s text', () => {
    const [log] = elements(panel(), 'ol');
    expect(elements(log!, 'li').map((line) => text(line))).toEqual(['bryn: Good luck', 'ada: Thanks']);
    const [watching] = elements(panel({ channel: 'spectators' }), 'ol');
    expect(elements(watching!, 'li').map((line) => text(line))).toEqual(['wren: Well played']);
    expect(text(panel({ channel: 'spectators' }))).toContain('Players do not see them.');
  });

  it('announces new lines politely and never takes the focus', () => {
    const markup = panel();
    const log = openingTag(elements(markup, 'ol')[0]!);
    expect(log).toContain('role="log"');
    expect(log).toContain('aria-live="polite"');
    expect(markup).not.toContain('autofocus');
    expect(markup).not.toContain('aria-live="assertive"');
    expect(markup).not.toMatch(/role="alert(dialog)?"/);
    expect(attrs(markup, 'tabindex')).toEqual([]);
  });

  it('shows a "slow down" notice when the server limited this sender, as a status', () => {
    expect(text(panel())).not.toContain('Slow down');
    const [notice] = elements(panel({ slowDown: true }), 'p', /data-notice="slow-down"/);
    expect(openingTag(notice!)).toContain('role="status"');
    expect(text(notice!)).toContain('Slow down');
  });

  it('says so when there are no messages, and disables the phrases without a connection', () => {
    expect(text(elements(panel({ lines: [] }), 'ol')[0]!)).toBe('No messages yet.');
    for (const button of elements(panel({ disabled: true }), 'button')) expect(keyboardFaults(button)).toEqual(['disabled']);
  });
});

describe('SeatControls (T043)', () => {
  const controls = (info: SeatInfo, change: Partial<{ over: boolean; reclaimed: boolean; confirming: boolean; disabled: boolean; part: 'all' | 'notices' | 'resign' }> = {}): string =>
    html(SeatControls, { info, onreclaim: noop, onresign: noop, ...change });
  const playing: SeatInfo = { seat: 0, controller: 'human', connected: true, left: null };

  it('offers "resign" to a player in control, as a button', () => {
    const buttons = elements(controls(playing), 'button');
    expect(buttons.map((button) => text(button))).toEqual(['Resign']);
    expect(keyboardFaults(buttons[0]!)).toEqual([]);
  });

  it('asks before resigning: the confirmation says what happens and has both answers', () => {
    const markup = controls(playing, { confirming: true });
    expect(text(markup)).toContain('Resign from this match? A bot takes your seat');
    expect(elements(markup, 'button').map((button) => [attrs(button, 'data-action')[0], text(button)])).toEqual([
      ['resign-confirm', 'Yes, resign'], ['resign-cancel', 'Keep playing'],
    ]);
    // The first press only opens the question.
    expect(attrs(controls(playing), 'data-action')).toEqual(['resign']);
  });

  it('tells a player on autopilot so, with a "take back control" button', () => {
    const markup = controls({ ...playing, controller: 'autopilot' });
    expect(text(markup)).toContain('Your seat is on autopilot');
    expect(attrs(markup, 'data-icon')).toContain('autopilot');
    const [button] = elements(markup, 'button', /data-action="reclaim"/);
    expect(text(button!)).toBe('Take back control');
    expect(keyboardFaults(button!)).toEqual([]);
  });

  it('says that control comes back from the next decision once the server accepted', () => {
    const markup = controls({ ...playing, controller: 'autopilot' }, { reclaimed: true });
    expect(text(markup)).toContain('You are back in control from the next decision.');
    expect(elements(markup, 'button', /data-action="reclaim"/)).toHaveLength(0);
  });

  it('tells a forfeited player what happened and that they can keep watching, and offers nothing to press', () => {
    const forfeited = controls({ ...playing, controller: 'bot', left: 'forfeited' });
    expect(text(forfeited)).toBe('You were away too long. A bot plays your seat. You can keep watching.');
    expect(elements(forfeited, 'button')).toHaveLength(0);
    expect(forfeited).toContain('role="status"');

    expect(text(controls({ ...playing, controller: 'bot', left: 'noShow' }))).toBe('You made no first move in time. A bot plays your seat. You can keep watching.');
    expect(text(controls({ ...playing, controller: 'bot', left: 'resigned' }))).toBe('You resigned. A bot plays your seat. You can keep watching.');
  });

  it('can be shown in two parts: the notices in one place, "resign" in another', () => {
    const autopilot: SeatInfo = { ...playing, controller: 'autopilot' };
    expect(attrs(controls(autopilot, { part: 'notices' }), 'data-action')).toEqual(['reclaim']);
    expect(attrs(controls(autopilot, { part: 'resign' }), 'data-action')).toEqual(['resign']);
    expect(attrs(controls(autopilot), 'data-action')).toEqual(['reclaim', 'resign']);
    // A part with nothing to say leaves no empty box behind.
    expect(text(controls(playing, { part: 'notices' }))).toBe('');
    expect(elements(controls(playing, { part: 'notices' }), 'div')).toHaveLength(0);
    const left: SeatInfo = { ...playing, controller: 'bot', left: 'resigned' };
    expect(elements(controls(left, { part: 'resign' }), 'div')).toHaveLength(0);
    expect(text(controls(left, { part: 'notices' }))).toContain('You resigned.');
  });

  it('moves the focus with the controls: into the question when it opens, back to "resign" when it closes', () => {
    // The action itself: it focuses the element it is put on, when told to.
    let focused = 0;
    const node = { focus: () => { focused += 1; } };
    takeFocus(node, false);
    expect(focused).toBe(0);
    takeFocus(node, true);
    takeFocus(node);
    expect(focused).toBe(2);

    // The question can hold the focus, and says what it is.
    const [group] = elements(controls(playing, { confirming: true }), 'div', /role="group"/);
    expect(openingTag(group!)).toContain('tabindex="-1"');
    expect(openingTag(group!)).toContain('aria-label="Resign from this match?"');

    // Where the action is wired. A rendered page is needed to see the focus move; this reads the source.
    const source = seatControlsSource.replace(/\s+/g, ' ');
    expect(source).toMatch(/<div class="confirm"[^>]*use:takeFocus=\{moved === 'to-question'\}/);
    expect(source).toMatch(/data-action="resign" use:takeFocus=\{moved === 'to-resign'\}/);
    expect(source).toMatch(/function ask\(\): void \{ moved = 'to-question'; asking = true; \}/);
    expect(source).toMatch(/function answer\(resign: boolean\): void \{ moved = 'to-resign'; asking = false;/);
    // Nothing takes the focus before a press.
    expect(source).toContain("$state<'nowhere' | 'to-question' | 'to-resign'>('nowhere')");
  });

  it('offers nothing once the match is over', () => {
    expect(elements(controls(playing, { over: true }), 'button')).toHaveLength(0);
    expect(elements(controls({ ...playing, controller: 'autopilot' }, { over: true }), 'button')).toHaveLength(0);
  });
});

describe('Lobby (T026)', () => {
  const BOTS = [{ id: 'random', label: 'Random bidder' }, { id: 'heuristic', label: 'Careful bidder' }];
  const lobby = (state = lobbyState(), change: Partial<{ notice: string | null; disabled: boolean }> = {}): string =>
    html(Lobby, { lobby: state, bots: BOTS, onseat: noop, onleave: noop, onbot: noop, onremove: noop, onstart: noop, ...change });
  const seatOf = (markup: string, seat: number): string => elements(markup, 'li', new RegExp(`data-seat="${seat}"`))[0]!;
  const actions = (markup: string): (string | undefined)[] => elements(markup, 'button').map((button) => attrs(button, 'data-action')[0]);

  it('shows a handle and a bot\'s label as text, whatever they hold, in the seat and in the names of its buttons', () => {
    const state = lobbyState({
      seats: [
        { seat: 0, occupant: { kind: 'human', userId: 'user_fixture_ada', handle: 'ada' }, team: null },
        { seat: 1, occupant: { kind: 'bot', botId: 'heuristic', label: HOSTILE }, team: null },
        { seat: 2, occupant: { kind: 'human', userId: 'user_fixture_bryn', handle: HOSTILE }, team: null },
      ],
    });
    const markup = html(Lobby, { lobby: state, bots: [{ id: 'random', label: HOSTILE }], onseat: noop, onleave: noop, onbot: noop, onremove: noop, onstart: noop });
    expectEscaped(markup);
    // In an attribute the quotes are entities too: the name cannot close it.
    for (const tag of markup.match(/<[a-z][^>]*>/g) ?? []) expect(tag).not.toContain('onerror');
  });

  it('gives its hint an id of its own on every instance, and the start button points at it', () => {
    const one = lobby();
    const [hintId] = attrs(elements(one, 'p', /id="[^"]*start-hint"/)[0]!, 'id');
    expect(hintId).toBeDefined();
    expect(hintId).not.toBe('lobby-start-hint');
    expect(attrs(elements(one, 'button', /data-action="start"/)[0]!, 'aria-describedby')).toEqual([hintId]);

    const two = html(TwoLobbies, { lobby: lobbyState() });
    const ids = elements(two, 'p', /id="[^"]*start-hint"/).map((hint) => attrs(hint, 'id')[0]);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(elements(two, 'button', /data-action="start"/).map((button) => attrs(button, 'aria-describedby')[0])).toEqual(ids);
  });

  it('shows the room code and every seat with who sits there; a bot is marked by the word "Bot"', () => {
    const markup = lobby();
    expect(text(markup)).toContain('Room code K7M2QX');
    expect(text(seatOf(markup, 0))).toContain('Seat 1 ada You');
    expect(text(seatOf(markup, 1))).toContain('Seat 2 Careful bidder Bot');
    expect(attrs(seatOf(markup, 1), 'data-icon')).toContain('bot');
    expect(text(seatOf(markup, 2))).toContain('Seat 3 Empty');
  });

  it('gives the host the bots, removing and the start; the start waits for every seat', () => {
    const markup = lobby();
    expect(actions(seatOf(markup, 0))).toEqual(['leave']);
    expect(actions(seatOf(markup, 1))).toEqual(['clear-bot']);
    expect(actions(seatOf(markup, 2))).toEqual(['sit', 'add-bot', 'add-bot']);
    expect(elements(seatOf(markup, 2), 'button').map((button) => text(button))).toEqual([
      'Move here, Seat 3', 'Add bot: Random bidder on Seat 3', 'Add bot: Careful bidder on Seat 3',
    ]);
    const [start] = elements(markup, 'button', /data-action="start"/);
    expect(keyboardFaults(start!)).toEqual(['disabled']);
    expect(text(markup)).toContain('One seat is still empty. Every seat must be taken, by a player or a bot, before the match can start.');

    const full = lobby(lobbyState({ seats: lobbyState().seats.map((seat) => (seat.seat === 2 ? { ...seat, occupant: { kind: 'human', userId: 'user_fixture_bryn', handle: 'bryn' } } : seat)) }));
    expect(keyboardFaults(elements(full, 'button', /data-action="start"/)[0]!)).toEqual([]);
    expect(text(seatOf(full, 2))).toContain('Remove bryn');
  });

  it('gives a visitor a seat to take and none of the host\'s controls', () => {
    const markup = lobby(lobbyState({ you: { ...SPECTATOR, role: 'visitor' } }));
    expect(actions(markup)).toEqual(['sit']);
    expect(text(markup)).toContain('Take a free seat to play.');
    expect(text(markup)).toContain('The host starts the match once every seat is taken.');
  });

  it('tells a removed visitor so and offers no seat', () => {
    const markup = lobby(lobbyState({ you: { ...SPECTATOR, role: 'visitor', removed: true } }));
    expect(text(markup)).toContain('The host removed you from this room. You cannot take a seat in it.');
    expect(actions(markup)).toEqual([]);
  });

  it('shows what the server refused, as an alert, and every control is a button', () => {
    const markup = lobby(lobbyState(), { notice: refusalText('SEAT_TAKEN') });
    const [notice] = elements(markup, 'p', /data-notice="refusal"/);
    expect(openingTag(notice!)).toContain('role="alert"');
    expect(text(notice!)).toBe('That seat is taken.');
    for (const button of elements(markup, 'button')) expect(openingTag(button)).toContain('type="button"');
  });
});

describe('the client\'s own words', () => {
  it('has a sentence for every refusal code of the protocol, and one for a code it does not know', () => {
    for (const code of SOCKET_ERROR_CODES) expect(refusalText(code), code).not.toBe('That did not work.');
    expect(refusalText('SOMETHING_NEW')).toBe('That did not work.');
  });
});
