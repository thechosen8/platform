// The HTTP payloads of the room routes (tasks T005; contracts/realtime-protocol.md section 1).
// The file runs unchanged under Vitest on Node and under `bun test`.
import { describe, expect, it } from 'vitest';
import {
  ConnectResponse, CreateRoomRequest, CreateRoomResponse, ErrorBody, ROOM_HTTP_ERROR_CODES, ROOM_INVALID_FIELDS, ReplayResponse,
  RoomInvalidDetail, RoomLookupResponse, StepRecord, URL_MAX,
} from '../src/index.ts';
import { HTTP_EXAMPLES, SEED, TICKET } from './examples.ts';

type Json = Record<string, unknown>;
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const example = (name: string): Json => copy(HTTP_EXAMPLES[name]) as Json;
const SCHEMAS = { CreateRoomRequest, CreateRoomResponse, RoomLookupResponse, ConnectResponse, ReplayResponse, RoomInvalidDetail, ErrorBody };

describe('the HTTP payloads', () => {
  for (const [name, schema] of Object.entries(SCHEMAS)) {
    it(`${name}: a valid example parses and comes out unchanged`, () => {
      expect(schema.parse(example(name))).toEqual(HTTP_EXAMPLES[name]);
    });

    it(`${name}: unknown keys are dropped`, () => {
      expect(schema.parse({ ...example(name), hostUserId: 'u_ada', rated: true })).toEqual(HTTP_EXAMPLES[name]);
    });
  }

  it('names the codes the room routes add', () => {
    // a caller without a session gets 003's UNAUTHENTICATED, which is not a code of these routes
    expect([...ROOM_HTTP_ERROR_CODES]).toEqual(['ROOM_INVALID', 'RATE_LIMITED', 'ROOM_NOT_FOUND', 'MATCH_NOT_FOUND', 'SPECTATORS_OFF', 'MATCH_OVER', 'MATCH_RUNNING']);
    expect(URL_MAX).toBe(2048);
  });

  it('the detail of a ROOM_INVALID names one of the four fields of the request', () => {
    expect([...ROOM_INVALID_FIELDS]).toEqual(['gameId', 'options', 'seatCount', 'clockPreset']);
    expect(RoomInvalidDetail.shape.field.options).toEqual(['gameId', 'options', 'seatCount', 'clockPreset']);
    for (const field of ROOM_INVALID_FIELDS) {
      expect(RoomInvalidDetail.safeParse({ field }).success, field).toBe(true);
    }
    for (const field of ['spectatorsAllowed', 'seats', '', 3, null]) {
      expect(RoomInvalidDetail.safeParse({ field }).success, String(field)).toBe(false);
    }
    expect(RoomInvalidDetail.safeParse({}).success).toBe(false);
  });

  it('every closed list is exactly the contract\'s', () => {
    expect(RoomLookupResponse.shape.status.options).toEqual(['waiting', 'countdown', 'running']);
    expect(StepRecord.shape.batch.element.shape.by.options).toEqual(['player', 'bot', 'default']);
    for (const by of ['player', 'bot', 'default']) {
      const replay = example('ReplayResponse');
      ((replay['steps'] as Json[])[0]!['batch'] as Json[])[0]!['by'] = by;
      expect(ReplayResponse.safeParse(replay).success, by).toBe(true);
    }
    for (const by of ['server', 'autopilot', 'human', '']) {
      const replay = example('ReplayResponse');
      ((replay['steps'] as Json[])[0]!['batch'] as Json[])[0]!['by'] = by;
      expect(ReplayResponse.safeParse(replay).success, by).toBe(false);
    }
  });

  it('a stored step is numbered from 1: a step 0 is refused', () => {
    for (const [step, ok] of [[0, false], [-1, false], [1.5, false], [1, true], [2, true]] as const) {
      const replay = example('ReplayResponse');
      (replay['steps'] as Json[])[0]!['step'] = step;
      expect(ReplayResponse.safeParse(replay).success, String(step)).toBe(ok);
    }
  });

  it('a room request: spectatorsAllowed may be left out, nothing else', () => {
    const rest = example('CreateRoomRequest');
    delete rest['spectatorsAllowed'];
    expect(CreateRoomRequest.safeParse(rest).success).toBe(true);
    for (const key of ['gameId', 'options', 'seatCount', 'clockPreset']) {
      const body = example('CreateRoomRequest');
      delete body[key];
      expect(CreateRoomRequest.safeParse(body).success, key).toBe(false);
    }
  });

  it('a room request: refuses a seat count that no game can have and values of the wrong type', () => {
    for (const seatCount of [0, 1, 9, 2.5, '4', null]) {
      expect(CreateRoomRequest.safeParse({ ...example('CreateRoomRequest'), seatCount }).success, String(seatCount)).toBe(false);
    }
    for (const seatCount of [2, 8]) {
      expect(CreateRoomRequest.safeParse({ ...example('CreateRoomRequest'), seatCount }).success).toBe(true);
    }
    expect(CreateRoomRequest.safeParse({ ...example('CreateRoomRequest'), gameId: '' }).success).toBe(false);
    expect(CreateRoomRequest.safeParse({ ...example('CreateRoomRequest'), gameId: 'x'.repeat(65) }).success).toBe(false);
    expect(CreateRoomRequest.safeParse({ ...example('CreateRoomRequest'), clockPreset: 3 }).success).toBe(false);
    expect(CreateRoomRequest.safeParse({ ...example('CreateRoomRequest'), spectatorsAllowed: null }).success).toBe(false);
  });

  it('a lookup answer: only a room that waits, counts down or runs', () => {
    for (const status of ['waiting', 'countdown', 'running']) {
      expect(RoomLookupResponse.safeParse({ ...example('RoomLookupResponse'), status }).success).toBe(true);
    }
    for (const status of ['finished', 'aborted', 'closed', '']) {
      expect(RoomLookupResponse.safeParse({ ...example('RoomLookupResponse'), status }).success).toBe(false);
    }
    expect(RoomLookupResponse.safeParse({ ...example('RoomLookupResponse'), seatsFree: 9 }).success).toBe(false);
    expect(RoomLookupResponse.safeParse({ ...example('RoomLookupResponse'), seatsFree: -1 }).success).toBe(false);
  });

  it('a connect answer: the ticket is 32 bytes in base64url', () => {
    expect(TICKET).toHaveLength(43);
    for (const ticket of ['', 'A'.repeat(42), 'A'.repeat(44), `${'A'.repeat(42)}+`, `${'A'.repeat(42)}=`]) {
      expect(ConnectResponse.safeParse({ ...example('ConnectResponse'), ticket }).success, ticket).toBe(false);
    }
    expect(ConnectResponse.safeParse({ ...example('ConnectResponse'), ticket: `${'a'.repeat(41)}-_` }).success).toBe(true);
    expect(ConnectResponse.safeParse({ ...example('ConnectResponse'), expiresAt: 1.5 }).success).toBe(false);
  });

  it('a replay: the stored records, and the end with its discriminator', () => {
    const replay = example('ReplayResponse');
    expect(ReplayResponse.safeParse({ ...replay, end: { end: 'aborted', reason: 'cancelled' } }).success).toBe(true);
    expect(ReplayResponse.safeParse({ ...replay, end: { step: 1, outcome: {}, seed: SEED } }).success).toBe(false);
    expect(ReplayResponse.safeParse({ ...replay, config: { ...(replay['config'] as Json), v: 2 } }).success).toBe(false);
    expect(ReplayResponse.safeParse({ ...replay, config: { ...(replay['config'] as Json), seed: 'short' } }).success).toBe(false);
    const badOccupant = copy(replay);
    ((badOccupant['config'] as Json)['seats'] as Json[])[1]!['occupant'] = { kind: 'bot' };
    expect(ReplayResponse.safeParse(badOccupant).success).toBe(false);
    const badStep = copy(replay);
    ((badStep['steps'] as Json[])[0]!['batch'] as Json[])[0]!['by'] = 'server';
    expect(ReplayResponse.safeParse(badStep).success).toBe(false);
    const badLeave = copy(replay);
    (badLeave['leaves'] as Json[])[0]!['how'] = 'kicked';
    expect(ReplayResponse.safeParse(badLeave).success).toBe(false);
    for (const key of ['config', 'steps', 'leaves', 'end']) {
      const without = copy(replay);
      delete without[key];
      expect(ReplayResponse.safeParse(without).success, key).toBe(false);
    }
  });

  it('an error body: a code and a message, with an optional detail', () => {
    expect(ErrorBody.safeParse({ code: 'ROOM_NOT_FOUND', message: 'No such room.' }).success).toBe(true);
    expect(ErrorBody.safeParse({ code: 'ROOM_NOT_FOUND' }).success).toBe(false);
    expect(ErrorBody.safeParse({ message: 'No such room.' }).success).toBe(false);
    expect(ErrorBody.safeParse({ code: '', message: 'x' }).success).toBe(false);
  });
});
