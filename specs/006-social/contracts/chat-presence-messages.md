# Contract: Chat, Presence and Notification Messages

Envelope from the home and match socket protocol (004, `packages/protocol`): client to server `{ id, t, d }`, server to client `{ t, ch?, seq?, re?, now, d }`; every client command with an `id` gets exactly one `ack` or `err`. Schemas are Zod in `packages/protocol/src/home/{chat,presence,notif}.ts` and `packages/protocol/src/match/chat.ts`.

## Home socket: client to server

| `t` | `d` | Notes |
|---|---|---|
| `hello` | `{ resume: { ch: string, seq: number }[] }` | sent after (re)connect; server replays missed messages per channel |
| `sub` / `unsub` | `{ ch: 'lobby:<gameId>' \| 'conv:<id>' }` | lobby subscription requires the lobby gate (FR-019) |
| `chat.send` | `{ conv: number, body?: string, phrase?: string }` | exactly one of `body` (≤ 500 chars) or `phrase`; `id` de-duplicated for 2 minutes |
| `chat.read` | `{ conv: number, seq: number }` | moves `last_read_seq` forward only |
| `dm.open` | `{ user: string }` | returns `{ conv }` in the `ack`; refused if not allowed (FR-017) or blocked (neutral error) |
| `notif.read` | `{ ids: number[] } \| { all: true }` | |

## Home socket: server to client

| `t` | `ch` | `d` |
|---|---|---|
| `chat.msg` | `conv:<id>` or `lobby:<gameId>` | `{ conv, seq, sender: { id, handle } \| null, body?, phrase?, at }` |
| `chat.hidden` | same | `{ conv, seq }` (moderator hid a message, 007) |
| `chat.gap` | same | `{ conv, fromSeq, toSeq }`: more than 100 missed; fetch `GET /api/conversations/:id/messages?before=` |
| `presence` | `user:<me>` | `{ user, status: 'online' \| 'in-game' \| 'offline', watch?: { matchId } }` |
| `notif` | `user:<me>` | `{ id, kind, payload, at }` |
| `notif.count` | `user:<me>` | `{ unread }` |
| `friend.update` | `user:<me>` | `{ user, state: 'requested-in' \| 'requested-out' \| 'accepted' \| 'removed' }` |

## Match socket additions

| Direction | `t` | `d` |
|---|---|---|
| C→S | `chat.send` | as above; `conv` omitted: players write to the match conversation, spectators to the spectator conversation |
| S→C | `chat.msg` | as above; players never receive spectator messages |

## Error codes

| Code | When |
|---|---|
| `CHAT_NOT_ALLOWED` | not a member / guest free text / lobby gate closed / target does not accept DMs / a block applies (same code for all, FR-004) |
| `CHAT_TOO_LONG` | body over 500 characters |
| `CHAT_EMPTY` | body empty after trimming |
| `CHAT_MUTED` | 007 mute or chat ban active (`d.until` given) |
| `CHAT_NOT_YET` | 007 rule: account has not finished a match yet |
| `RATE_LIMITED` | 007 limits (`d.retryAfterMs`) |

## HTTP (typed client from the server's Hono types)

`GET /api/conversations` (list with unread counts), `GET /api/conversations/:id/messages?before=&limit=50`, `POST /api/friends/requests`, `POST /api/friends/requests/:id/{accept,decline}`, `DELETE /api/friends/:userId`, `POST/DELETE /api/blocks/:userId`, `GET /api/blocks`, `GET /api/notifications?before=`, `GET /api/users/:handle/badges`, `PATCH /api/me/settings { dmFromAnyone }`.

Every list endpoint applies the block filter server-side.
