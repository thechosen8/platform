// Protocol version 1 as schemas (tasks T005; contracts/realtime-protocol.md sections 3 to 6 and 8).
// The file runs unchanged under Vitest on Node and under `bun test`.
import { describe, expect, it } from 'vitest';
import {
  CLIENT_MESSAGE_TYPES, ChatChannel, ClientEnvelope, ClientMessage, Controller, DecisionInfo, HOST_REPLY_CODES, ID_MAX, LOBBY_ERROR_CODES,
  LeaveHow, MAX_FRAME_BYTES, MAX_SEATS, MIN_SEATS, MatchEnd, MatchSync, PROTOCOL_VERSION, Phase, QUICK_PHRASES, ROOM_CODE_MAX, Role,
  SERVER_MESSAGE_TYPES, SOCKET_ERROR_CODES, SUBPROTOCOL, ServerEnvelope, ServerLobbyClosed, ServerMessage, TEXT_MAX,
  TICKET_SUBPROTOCOL_PREFIX, readClientFrame,
} from '../src/index.ts';
import { CLIENT_EXAMPLES, NOW, SEED, SERVER_EXAMPLES, SERVER_VARIANTS } from './examples.ts';

type Json = Record<string, unknown>;
type Parser = { safeParse(value: unknown): { success: boolean } };
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const client = (t: string): Json => copy(CLIENT_EXAMPLES[t]) as Json;
const server = (t: string): Json => copy(SERVER_EXAMPLES[t]) as Json;
/** A copy of `message` with `d` changed. */
function withD(message: Json, change: (d: Json) => void): Json {
  const next = copy(message);
  change(next['d'] as Json);
  return next;
}
const accepts = (schema: Parser, value: unknown): boolean => schema.safeParse(value).success;

// The tables of the contract, written out here a second time on purpose.
const CLIENT_TYPES = ['sync', 'lobby.seat', 'lobby.leave', 'lobby.bot', 'lobby.remove', 'lobby.settings', 'start', 'act', 'resign', 'reclaim', 'chat.send', 'ping'];
const SERVER_TYPES = ['ack', 'err', 'lobby.state', 'lobby.closed', 'match.sync', 'match.step', 'match.locked', 'match.seat', 'match.end', 'chat.msg', 'pong'];
const HOST_CODES = ['NOT_RUNNING', 'STALE_STEP', 'NOT_YOUR_TURN', 'SEAT_NOT_CONTROLLED', 'ALREADY_SUBMITTED', 'INVALID_ACTION', 'ILLEGAL'];
const LOBBY_CODES = ['NOT_HOST', 'NOT_SEATED', 'SEAT_TAKEN', 'SEAT_INVALID', 'REMOVED', 'MATCH_STARTED', 'SEATS_EMPTY', 'ROOM_INVALID', 'BOT_UNKNOWN'];
const OTHER_CODES = ['SPECTATORS_OFF', 'RATE_LIMITED', 'BAD_MESSAGE'];

/** Keys of `d` that a message may leave out. Every other key is required. */
const OPTIONAL_IN_D: Record<string, string[]> = {
  'lobby.settings': ['options', 'clockPreset', 'spectatorsAllowed'],
  'err': ['reason', 'detail'],
  'match.step': ['startsAt'],
};

describe('the protocol version and the message lists', () => {
  it('is version 1 with its subprotocol', () => {
    expect(PROTOCOL_VERSION).toBe(1);
    expect(SUBPROTOCOL).toBe('chosen8.match.v1');
    expect(TICKET_SUBPROTOCOL_PREFIX).toBe('ticket.');
  });

  it('has the limits of sections 2 and 10', () => {
    expect(MAX_FRAME_BYTES).toBe(16_384);
    expect(ID_MAX).toBe(64);
    expect(TEXT_MAX).toBe(1024);
    expect(MIN_SEATS).toBe(2);
    expect(MAX_SEATS).toBe(8);
    expect(ROOM_CODE_MAX).toBe(16);
  });

  it('has exactly the messages of sections 4 and 5, and an example of each', () => {
    expect([...CLIENT_MESSAGE_TYPES]).toEqual(CLIENT_TYPES);
    expect([...SERVER_MESSAGE_TYPES]).toEqual(SERVER_TYPES);
    expect(Object.keys(CLIENT_EXAMPLES)).toEqual(CLIENT_TYPES);
    expect(Object.keys(SERVER_EXAMPLES)).toEqual(SERVER_TYPES);
  });

  it('has exactly the error codes of section 6, the host\'s seven first', () => {
    expect([...HOST_REPLY_CODES]).toEqual(HOST_CODES);
    expect([...LOBBY_ERROR_CODES]).toEqual(LOBBY_CODES);
    expect([...SOCKET_ERROR_CODES]).toEqual([...HOST_CODES, ...LOBBY_CODES, ...OTHER_CODES]);
    for (const code of SOCKET_ERROR_CODES) {
      expect(accepts(ServerMessage, withD(server('err'), (d) => { d['code'] = code; })), code).toBe(true);
    }
  });

  it('has the quick phrases of section 8', () => {
    expect([...QUICK_PHRASES]).toEqual(['gl', 'wp', 'moment', 'thanks', 'oops']);
    for (const phrase of QUICK_PHRASES) {
      expect(accepts(ClientMessage, withD(client('chat.send'), (d) => { d['phrase'] = phrase; })), phrase).toBe(true);
    }
  });
});

describe('a valid example of every message parses and comes out unchanged', () => {
  for (const t of CLIENT_TYPES) {
    it(`client: ${t}`, () => {
      const parsed = ClientMessage.parse(client(t));
      expect(parsed).toEqual(CLIENT_EXAMPLES[t]);
      expect(parsed.t).toBe(t);
      expect(accepts(ClientEnvelope, client(t))).toBe(true);
    });
  }
  for (const t of SERVER_TYPES) {
    it(`server: ${t}`, () => {
      const parsed = ServerMessage.parse(server(t));
      expect(parsed).toEqual(SERVER_EXAMPLES[t]);
      expect(parsed.t).toBe(t);
      expect(accepts(ServerEnvelope, server(t))).toBe(true);
    });
  }
  for (const [name, example] of Object.entries(SERVER_VARIANTS)) {
    it(`server: ${name}`, () => {
      expect(ServerMessage.parse(copy(example))).toEqual(example);
    });
  }

  it('narrows on t', () => {
    const message = ClientMessage.parse(client('act'));
    if (message.t !== 'act') throw new Error('not an act');
    expect(message.d.step).toBe(3);
    const end = ServerMessage.parse(server('match.end'));
    if (end.t !== 'match.end' || end.d.end === 'aborted') throw new Error('not a ranked end');
    expect(end.d.seed).toBe(SEED);
  });

  it('accepts null where the contract says null', () => {
    expect(accepts(ClientMessage, withD(client('lobby.bot'), (d) => { d['botId'] = null; }))).toBe(true);
    expect(accepts(ServerMessage, withD(server('chat.msg'), (d) => { (d['from'] as Json)['seat'] = 0; }))).toBe(true);
    expect(accepts(ServerMessage, withD(server('match.sync'), (d) => { d['mine'] = null; d['decision'] = null; d['startsAt'] = NOW; }))).toBe(true);
  });

  it('lets the game\'s own values be any JSON value', () => {
    for (const action of [null, 0, 'pass', [1, 2], { nested: { deep: true } }]) {
      expect(ClientMessage.parse(withD(client('act'), (d) => { d['action'] = action; }))).toEqual({ id: 'c8', t: 'act', d: { step: 3, action } });
    }
    const step = ServerMessage.parse(withD(server('match.step'), (d) => { d['view'] = 'anything'; d['events'] = [1, 'two', null]; }));
    expect(step.d).toMatchObject({ view: 'anything', events: [1, 'two', null] });
  });
});

describe('what is refused', () => {
  it('an unknown t', () => {
    expect(accepts(ClientMessage, { id: 'c1', t: 'join', d: {} })).toBe(false);
    expect(accepts(ClientMessage, { id: 'c1', t: 'ack', d: {} })).toBe(false);
    expect(accepts(ClientMessage, { id: 'c1', d: {} })).toBe(false);
    expect(accepts(ServerMessage, { t: 'match.pause', now: NOW, d: {} })).toBe(false);
    expect(accepts(ServerMessage, { t: 'sync', now: NOW, d: {} })).toBe(false);
  });

  it('an envelope with a part missing', () => {
    for (const t of CLIENT_TYPES) {
      for (const key of ['id', 't', 'd']) {
        const message = client(t);
        delete message[key];
        expect(accepts(ClientMessage, message), `${t} without ${key}`).toBe(false);
      }
    }
    for (const t of SERVER_TYPES) {
      for (const key of ['t', 'now', 'd']) {
        const message = server(t);
        delete message[key];
        expect(accepts(ServerMessage, message), `${t} without ${key}`).toBe(false);
      }
    }
  });

  it('a missing field of d, for every field of every message that is not optional', () => {
    const all: [Parser, Json][] = [
      ...CLIENT_TYPES.map((t): [Parser, Json] => [ClientMessage, client(t)]),
      ...SERVER_TYPES.map((t): [Parser, Json] => [ServerMessage, server(t)]),
    ];
    let checked = 0;
    for (const [schema, message] of all) {
      const t = message['t'] as string;
      for (const key of Object.keys(message['d'] as Json)) {
        const without = withD(message, (d) => { delete d[key]; });
        const optional = (OPTIONAL_IN_D[t] ?? []).includes(key);
        expect(accepts(schema, without), `${t} without d.${key}`).toBe(optional);
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(50);
  });

  it('a missing field inside you, an occupant, a decision, a clock and a seat', () => {
    const cases: [string, (d: Json) => void][] = [
      ['lobby.state', (d) => { delete (d['you'] as Json)['removed']; }],
      ['lobby.state', (d) => { delete ((d['seats'] as Json[])[0]!['occupant'] as Json)['handle']; }],
      ['lobby.state', (d) => { delete ((d['seats'] as Json[])[1]!['occupant'] as Json)['label']; }],
      ['lobby.state', (d) => { delete ((d['seats'] as Json[])[1]!['occupant'] as Json)['kind']; }],
      ['lobby.state', (d) => { delete (d['seats'] as Json[])[2]!['team']; }],
      ['match.sync', (d) => { delete (d['decision'] as Json)['openedAt']; }],
      ['match.sync', (d) => { delete (d['decision'] as Json)['revisable']; }],
      ['match.sync', (d) => { delete ((d['decision'] as Json)['clocks'] as Json[])[0]!['dueAt']; }],
      ['match.sync', (d) => { delete (d['seats'] as Json[])[0]!['left']; }],
      ['match.sync', (d) => { (d['players'] as Json[])[0]!['occupant'] = null; }],   // a player is never an empty seat
      ['match.step', (d) => { delete (d['decision'] as Json)['step']; }],
      ['chat.msg', (d) => { delete (d['from'] as Json)['seat']; }],
    ];
    for (const [t, change] of cases) {
      expect(accepts(ServerMessage, withD(server(t), change)), `${t}: ${String(change)}`).toBe(false);
    }
    // the decision's own turn time is the one field a decision may leave out
    expect(accepts(ServerMessage, withD(server('match.sync'), (d) => { delete (d['decision'] as Json)['turnMs']; }))).toBe(true);
  });

  it('a wrong type', () => {
    const clientCases: [string, (d: Json) => void][] = [
      ['lobby.seat', (d) => { d['seat'] = '3'; }],
      ['lobby.bot', (d) => { d['botId'] = 7; }],
      ['lobby.bot', (d) => { d['botId'] = ''; }],
      ['lobby.remove', (d) => { d['userId'] = 12; }],
      ['lobby.remove', (d) => { d['userId'] = ''; }],
      ['lobby.settings', (d) => { d['spectatorsAllowed'] = 'yes'; }],
      ['lobby.settings', (d) => { d['clockPreset'] = 5; }],
      ['act', (d) => { d['step'] = '3'; }],
      ['act', (d) => { d['step'] = -1; }],
      ['act', (d) => { d['step'] = 2.5; }],
      ['chat.send', (d) => { d['channel'] = 'all'; }],
      ['chat.send', (d) => { d['phrase'] = 'hello there'; }],
      ['chat.send', (d) => { d['phrase'] = 3; }],
      ['ping', (d) => { d['t0'] = '0'; }],
      ['ping', (d) => { d['t0'] = null; }],
    ];
    for (const [t, change] of clientCases) {
      expect(accepts(ClientMessage, withD(client(t), change)), `${t}: ${String(change)}`).toBe(false);
    }
    for (const d of [null, [], 'x', 3]) {
      expect(accepts(ClientMessage, { id: 'c1', t: 'sync', d })).toBe(false);
    }
    const serverCases: [string, (d: Json) => void][] = [
      ['err', (d) => { d['code'] = 'NOPE'; }],
      ['err', (d) => { d['message'] = 4; }],
      ['err', (d) => { d['reason'] = 4; }],
      ['lobby.state', (d) => { (d['you'] as Json)['role'] = 'admin'; }],
      ['lobby.state', (d) => { (d['you'] as Json)['host'] = 1; }],
      ['lobby.state', (d) => { d['rulesVersion'] = 0; }],
      ['lobby.state', (d) => { d['closesAt'] = 12.5; }],
      ['lobby.state', (d) => { ((d['seats'] as Json[])[1]!['occupant'] as Json)['kind'] = 'ghost'; }],
      ['lobby.closed', (d) => { d['reason'] = 'kicked'; }],
      ['match.sync', (d) => { d['phase'] = 'waiting'; }],
      ['match.sync', (d) => { d['locked'] = [1.5]; }],
      ['match.sync', (d) => { d['end'] = { how: 'won', reason: 'x' }; }],
      ['match.sync', (d) => { (d['decision'] as Json)['resolveWhen'] = 'first'; }],
      ['match.sync', (d) => { (d['decision'] as Json)['seats'] = []; }],
      ['match.sync', (d) => { (d['seats'] as Json[])[0]!['controller'] = 'ai'; }],
      ['match.sync', (d) => { (d['seats'] as Json[])[0]!['left'] = 'kicked'; }],
      ['match.step', (d) => { d['events'] = {}; }],
      ['match.step', (d) => { d['timedOut'] = [8]; }],
      ['match.locked', (d) => { d['seats'] = [-1]; }],
      ['match.seat', (d) => { d['connected'] = 'yes'; }],
      ['match.end', (d) => { d['seed'] = 'not-a-seed'; }],
      ['match.end', (d) => { d['seed'] = SEED.toUpperCase(); }],
      ['match.end', (d) => { d['end'] = 'won'; }],
      ['chat.msg', (d) => { d['phrase'] = 'free text'; }],
      ['chat.msg', (d) => { d['at'] = '2026'; }],
      ['pong', (d) => { d['t0'] = 'x'; }],
    ];
    for (const [t, change] of serverCases) {
      expect(accepts(ServerMessage, withD(server(t), change)), `${t}: ${String(change)}`).toBe(false);
    }
    for (const now of [-1, 1.5, '1', null]) {
      expect(accepts(ServerMessage, { ...server('ack'), now })).toBe(false);
    }
  });

  it('an id of 0 or 65 characters, and one that is not text', () => {
    expect(accepts(ClientMessage, { ...client('sync'), id: '' })).toBe(false);
    expect(accepts(ClientMessage, { ...client('sync'), id: 'x'.repeat(65) })).toBe(false);
    expect(accepts(ClientMessage, { ...client('sync'), id: 7 })).toBe(false);
    expect(accepts(ClientMessage, { ...client('sync'), id: 'x' })).toBe(true);
    expect(accepts(ClientMessage, { ...client('sync'), id: 'x'.repeat(64) })).toBe(true);
    expect(ID_MAX).toBe(64);
    // the same holds for the envelope alone, and for `re`
    expect(accepts(ClientEnvelope, { ...client('sync'), id: 'x'.repeat(65) })).toBe(false);
    expect(accepts(ClientEnvelope, { ...client('sync'), id: '' })).toBe(false);
    expect(accepts(ServerMessage, { ...server('ack'), re: '' })).toBe(false);
    expect(accepts(ServerMessage, { ...server('ack'), re: 'x'.repeat(65) })).toBe(false);
  });

  it('a seat that is not a whole number from 0 to 7', () => {
    for (const seat of [-1, 8, 1.5, '1', null, true, Number.MAX_SAFE_INTEGER]) {
      expect(accepts(ClientMessage, withD(client('lobby.seat'), (d) => { d['seat'] = seat; })), `lobby.seat ${String(seat)}`).toBe(false);
      expect(accepts(ClientMessage, withD(client('lobby.bot'), (d) => { d['seat'] = seat; })), `lobby.bot ${String(seat)}`).toBe(false);
      expect(accepts(ServerMessage, withD(server('match.seat'), (d) => { d['seat'] = seat; })), `match.seat ${String(seat)}`).toBe(false);
    }
    for (const seat of [0, 7]) {
      expect(accepts(ClientMessage, withD(client('lobby.seat'), (d) => { d['seat'] = seat; }))).toBe(true);
    }
    expect(MAX_SEATS).toBe(8);
    // a spectator's seat is null; a player's is never a number outside the range
    expect(accepts(ServerMessage, withD(server('lobby.state'), (d) => { (d['you'] as Json)['seat'] = 8; }))).toBe(false);
  });

  it('an ack or a pong that names no command, while an err may', () => {
    const ack = server('ack');
    delete ack['re'];
    expect(accepts(ServerMessage, ack)).toBe(false);
    const pong = server('pong');
    delete pong['re'];
    expect(accepts(ServerMessage, pong)).toBe(false);
    expect(accepts(ServerMessage, { ...server('pong'), re: '' })).toBe(false);
    const err = server('err');
    delete err['re'];
    expect(accepts(ServerMessage, err)).toBe(true);
  });

  it('a match.end without its discriminator or without what its kind carries', () => {
    expect(accepts(ServerMessage, withD(server('match.end'), (d) => { delete d['end']; }))).toBe(false);
    for (const key of ['step', 'outcome', 'seed']) {
      expect(accepts(ServerMessage, withD(server('match.end'), (d) => { delete d[key]; })), key).toBe(false);
    }
    expect(accepts(ServerMessage, { t: 'match.end', now: NOW, d: { end: 'aborted' } })).toBe(false);
    // an aborted match has no ranking: the fields of the other kind are not carried along
    const aborted = ServerMessage.parse({ t: 'match.end', now: NOW, d: { end: 'aborted', reason: 'cancelled', seed: SEED, outcome: {} } });
    expect(aborted.d).toEqual({ end: 'aborted', reason: 'cancelled' });
  });

  it('null or undefined for a field that is left out when it has no value (section 10)', () => {
    expect(accepts(ServerMessage, withD(server('match.step'), (d) => { d['startsAt'] = null; }))).toBe(false);
    expect(accepts(ServerMessage, { ...server('err'), re: null })).toBe(false);
    expect(accepts(ServerMessage, { ...server('err'), re: undefined })).toBe(false);
    expect(accepts(ClientMessage, withD(client('lobby.settings'), (d) => { d['clockPreset'] = null; }))).toBe(false);
    expect(accepts(ClientMessage, withD(client('lobby.settings'), (d) => { d['spectatorsAllowed'] = null; }))).toBe(false);
    expect(accepts(ServerMessage, withD(server('match.sync'), (d) => { (d['decision'] as Json)['turnMs'] = null; }))).toBe(false);
    expect(accepts(ServerMessage, withD(server('err'), (d) => { d['reason'] = null; }))).toBe(false);
  });

  it('more than the limits allow', () => {
    const long = 'x'.repeat(ID_MAX + 1);
    expect(accepts(ClientMessage, withD(client('lobby.remove'), (d) => { d['userId'] = long; }))).toBe(false);
    expect(accepts(ClientMessage, withD(client('lobby.bot'), (d) => { d['botId'] = long; }))).toBe(false);
    expect(accepts(ClientMessage, withD(client('lobby.settings'), (d) => { d['clockPreset'] = long; }))).toBe(false);
    expect(accepts(ServerMessage, withD(server('lobby.state'), (d) => { (d['you'] as Json)['handle'] = long; }))).toBe(false);
    expect(accepts(ServerMessage, withD(server('lobby.state'), (d) => { d['gameId'] = long; }))).toBe(false);
    expect(accepts(ServerMessage, withD(server('err'), (d) => { d['message'] = 'x'.repeat(TEXT_MAX + 1); }))).toBe(false);
    expect(accepts(ServerMessage, withD(server('err'), (d) => { d['message'] = 'x'.repeat(TEXT_MAX); }))).toBe(true);
    const nine = Array.from({ length: MAX_SEATS + 1 }, (_, seat) => ({ seat: seat % MAX_SEATS, occupant: null, team: null }));
    expect(accepts(ServerMessage, withD(server('lobby.state'), (d) => { d['seats'] = nine; }))).toBe(false);
    expect(accepts(ServerMessage, withD(server('lobby.state'), (d) => { d['seatCount'] = 9; }))).toBe(false);
    // a table has 2 to 8 seats
    for (const [seatCount, ok] of [[0, false], [1, false], [2, true], [8, true], [2.5, false]] as const) {
      expect(accepts(ServerMessage, withD(server('lobby.state'), (d) => { d['seatCount'] = seatCount; })), String(seatCount)).toBe(ok);
    }
    expect(accepts(ServerMessage, withD(server('match.locked'), (d) => { d['seats'] = [0, 1, 2, 3, 4, 5, 6, 7, 0]; }))).toBe(false);
    expect(accepts(ServerMessage, withD(server('match.locked'), (d) => { d['seats'] = [0, 1, 2, 3, 4, 5, 6, 7]; }))).toBe(true);
  });
});

describe('every closed list is exactly the contract\'s', () => {
  it('holds the listed values and no other', () => {
    expect(Role.options).toEqual(['player', 'visitor', 'spectator']);
    expect(Phase.options).toEqual(['countdown', 'running', 'finished', 'aborted']);
    expect(Controller.options).toEqual(['human', 'autopilot', 'bot']);
    expect(LeaveHow.options).toEqual(['resigned', 'forfeited', 'noShow']);
    expect(ChatChannel.options).toEqual(['players', 'spectators']);
    expect(DecisionInfo.shape.resolveWhen.options).toEqual(['all', 'any']);
    expect(ServerLobbyClosed.shape.d.shape.reason.options).toEqual(['empty', 'idle']);
    expect(MatchSync.shape.end.unwrap().shape.how.options).toEqual(['complete', 'cap', 'all-left', 'aborted']);
    const [ranked, aborted] = MatchEnd.options;
    expect(ranked.shape.end.options).toEqual(['complete', 'cap', 'all-left']);
    expect(aborted.shape.end.value).toBe('aborted');
    expect(MatchEnd.options).toHaveLength(2);
  });

  it('refuses a value outside it, in the message that carries it', () => {
    const outside = ['host', 'waiting', 'default', 'kicked', 'all', 'first', 'full', 'won', 'player', ''];
    const places: [string, (d: Json, value: string) => void, string[]][] = [
      ['lobby.state', (d, value) => { (d['you'] as Json)['role'] = value; }, ['player', 'visitor', 'spectator']],
      ['match.sync', (d, value) => { d['phase'] = value; }, ['countdown', 'running', 'finished', 'aborted']],
      ['match.seat', (d, value) => { d['controller'] = value; }, ['human', 'autopilot', 'bot']],
      ['match.seat', (d, value) => { d['left'] = value; }, ['resigned', 'forfeited', 'noShow']],
      ['chat.msg', (d, value) => { d['channel'] = value; }, ['players', 'spectators']],
      ['match.step', (d, value) => { (d['decision'] as Json)['resolveWhen'] = value; }, ['all', 'any']],
      ['lobby.closed', (d, value) => { d['reason'] = value; }, ['empty', 'idle']],
      ['match.sync', (d, value) => { d['end'] = { how: value, reason: 'x' }; }, ['complete', 'cap', 'all-left', 'aborted']],
      ['match.end', (d, value) => { d['end'] = value; }, ['complete', 'cap', 'all-left']],
    ];
    for (const [t, set, listed] of places) {
      for (const value of listed) {
        expect(accepts(ServerMessage, withD(server(t), (d) => { set(d, value); })), `${t}: ${value}`).toBe(true);
      }
      for (const value of outside.filter((candidate) => !listed.includes(candidate))) {
        expect(accepts(ServerMessage, withD(server(t), (d) => { set(d, value); })), `${t}: ${value}`).toBe(false);
      }
    }
    for (const channel of outside) {
      expect(accepts(ClientMessage, withD(client('chat.send'), (d) => { d['channel'] = channel; })), channel).toBe(false);
    }
  });
});

describe('re is on ack, err and pong and on no other message (section 3)', () => {
  it('is dropped from every other server message', () => {
    for (const t of SERVER_TYPES.filter((type) => !['ack', 'err', 'pong'].includes(type))) {
      const parsed = ServerMessage.parse({ ...server(t), re: 'c1' });
      expect(parsed, t).toEqual(SERVER_EXAMPLES[t]);
      expect('re' in parsed, t).toBe(false);
    }
  });

  it('is kept on the three that answer a command', () => {
    for (const t of ['ack', 'err', 'pong']) {
      expect(ServerMessage.parse(server(t))).toMatchObject({ re: (SERVER_EXAMPLES[t] as Json)['re'] });
    }
    // the envelope alone allows it, whatever the t
    expect(ServerEnvelope.parse({ ...server('match.step'), re: 'c1' })).toMatchObject({ re: 'c1' });
  });
});

describe('unknown keys are dropped, not passed on', () => {
  it('in d', () => {
    const parsed = ClientMessage.parse(withD(client('lobby.seat'), (d) => { d['userId'] = 'u_other'; d['as'] = 'host'; }));
    expect(parsed).toEqual(CLIENT_EXAMPLES['lobby.seat']);
    expect(ClientMessage.parse(withD(client('sync'), (d) => { d['full'] = true; }))).toEqual(CLIENT_EXAMPLES['sync']);
    // there is no seat to forge on an action: the seat comes from the connection
    expect(ClientMessage.parse(withD(client('act'), (d) => { d['seat'] = 5; }))).toEqual(CLIENT_EXAMPLES['act']);
    expect(ClientMessage.parse(withD(client('resign'), (d) => { d['seat'] = 5; }))).toEqual(CLIENT_EXAMPLES['resign']);
  });

  it('free text on chat.send: protocol version 1 carries a phrase id and nothing else', () => {
    const parsed = ClientMessage.parse(withD(client('chat.send'), (d) => { d['text'] = 'anything typed'; }));
    expect(parsed).toEqual(CLIENT_EXAMPLES['chat.send']);
    expect(JSON.stringify(parsed)).not.toContain('anything typed');
    const out = ServerMessage.parse(withD(server('chat.msg'), (d) => { d['text'] = 'anything typed'; (d['from'] as Json)['userId'] = 'u_bo'; }));
    expect(out).toEqual(SERVER_EXAMPLES['chat.msg']);
  });

  it('in the envelope', () => {
    expect(ClientMessage.parse({ ...client('sync'), seq: 4, seat: 2 })).toEqual(CLIENT_EXAMPLES['sync']);
    expect(ServerMessage.parse({ ...server('lobby.closed'), seq: 9 })).toEqual(SERVER_EXAMPLES['lobby.closed']);
    expect(ClientEnvelope.parse({ ...client('sync'), seq: 4 })).toEqual(CLIENT_EXAMPLES['sync']);
  });

  it('inside the nested objects the protocol defines', () => {
    const parsed = ServerMessage.parse(withD(server('match.sync'), (d) => {
      (d['you'] as Json)['email'] = 'someone@mail.example';
      ((d['players'] as Json[])[0]!['occupant'] as Json)['sessionId'] = 's1';
      (d['decision'] as Json)['slots'] = [{ seat: 1, answer: { bid: 9 } }];
      ((d['decision'] as Json)['clocks'] as Json[])[0]!['bankMs'] = 5;
      (d['seats'] as Json[])[0]!['missed'] = 2;
      d['seed'] = SEED;
      d['state'] = { hands: [[1], [2]] };
    }));
    expect(parsed).toEqual(SERVER_EXAMPLES['match.sync']);
    const text = JSON.stringify(parsed);
    for (const leaked of ['someone@mail.example', 'sessionId', 'slots', 'bankMs', 'missed', SEED, 'hands']) {
      expect(text).not.toContain(leaked);
    }
  });

  it('but never inside what is the game\'s', () => {
    const view = { hand: [1], extra: { kept: true } };
    const parsed = ServerMessage.parse(withD(server('match.step'), (d) => { d['view'] = view; }));
    expect(parsed.t === 'match.step' && parsed.d.view).toEqual(view);
  });
});

describe('readClientFrame: one call for an inbound frame', () => {
  it('gives the message', () => {
    expect(readClientFrame(client('act'))).toEqual({ ok: true, message: CLIENT_EXAMPLES['act'] });
  });

  it('gives the id to answer for an object with a usable id, whatever else is wrong with it', () => {
    expect(readClientFrame({ id: 'c1', d: {} }), 'no t').toEqual({ ok: false, id: 'c1' });
    expect(readClientFrame({ id: 'c2', t: 'join', d: {} }), 'an unknown t').toEqual({ ok: false, id: 'c2' });
    expect(readClientFrame({ id: 'c3', t: 'sync' }), 'no d').toEqual({ ok: false, id: 'c3' });
    expect(readClientFrame({ id: 'c4', t: 'lobby.seat', d: { seat: 8 } }), 'a d that fails its schema').toEqual({ ok: false, id: 'c4' });
    expect(readClientFrame({ id: 'c5', t: 'act', d: {} })).toEqual({ ok: false, id: 'c5' });
    expect(readClientFrame({ id: 'c6', t: 5, d: {} })).toEqual({ ok: false, id: 'c6' });
    expect(readClientFrame({ id: 'c7', t: 'sync', d: [] })).toEqual({ ok: false, id: 'c7' });
    expect(readClientFrame({ id: 'c8' })).toEqual({ ok: false, id: 'c8' });
    expect(readClientFrame({ id: 'x'.repeat(64), t: 'sync', d: null })).toEqual({ ok: false, id: 'x'.repeat(64) });
  });

  it('gives no id when there is none to answer', () => {
    const frames = [
      null, 'text', 7, true, [], ['c1'], [{ id: 'c1' }], {}, { t: 'sync', d: {} }, { id: '', t: 'sync', d: {} }, { id: 'x'.repeat(65), t: 'sync', d: {} },
      { id: 7, t: 'sync', d: {} }, { id: null, t: 'sync', d: {} }, { id: ['c1'], t: 'sync', d: {} }, { id: { id: 'c1' }, t: 'sync', d: {} },
    ];
    for (const frame of frames) {
      expect(readClientFrame(frame), JSON.stringify(frame)).toEqual({ ok: false });
    }
  });
});
