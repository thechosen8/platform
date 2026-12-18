# CHOSEN8 Platform

CHOSEN8 is a browser game platform where every table seats up to eight players: accounts, public profiles, ratings, leaderboards, badges, friends and chat, built on a reusable game engine so that new games plug in without platform changes. Its first game is **Lanternreach** (working title), an original territory-holding strategy game with simultaneous turns.

![Planning a Tide in the Lanternreach demo](docs/lanternreach-demo.png)

## Status

| Part | State |
|---|---|
| Lanternreach rules, bots and simulator | Built and tested (`games/conquest`, `tools/sim`) |
| Single-player demo against seven bots | Built (`apps/demo`) |
| Specifications for the whole platform | Written (`specs/`, eight features) |
| Engine, accounts, live play, ratings, social features | Not started; see [the roadmap](docs/ROADMAP.md) |

## Try the demo

Requires Bun 1.4+ and Node.js 24.

```sh
bun install
bun run demo
```

Then open http://127.0.0.1:5180. Press **Play** to lead a guild against seven bots, or **Watch a match** to see a whole match play itself in under a minute. **Suggest** fills in a bot's orders if you just want to click through.

## Commands

| Command | What it does |
|---|---|
| `bun run test` | All workspace test suites, run sequentially with at most two workers |
| `bun run typecheck` | TypeScript check of the packages, server and demo |
| `bun run boundaries` | Import boundary and runtime-global checks (configured in 001 story 2). Needs Node.js 24.18.0 or newer, the lowest version declared in `package.json` (`engines`); on an older one the script stops and says so |
| `bun run sim` | 1,000 bot-only matches and a balance report (`-- --matches N --seed S`; `-- --sweep` compares rule variants) |
| `bun run demo` | Demo on 127.0.0.1:5180 |
| `bun run demo:build` | Production build of the demo |
| `bun run demo:verify` | Plays full matches through the real page in headless Microsoft Edge and fails on any console error |

## Lanternreach in brief

Eight lantern guilds compete over a broken sky of floating shards. Everyone plans in secret at the same time, then the round resolves at once. There are no dice: the biggest force takes a shard and keeps the difference over the runner-up. Nobody is eliminated, and the winner is the guild with the most Glow after the last Bell.

The number eight is structural: 8 seats, 8 home regions, 8 scoring Bells, at most 8 sparks on a shard, and a central ring of 8 shards.

The complete rules, the glossary and the record of every tuning change with its simulation evidence are in [games/conquest/RULES.md](games/conquest/RULES.md).

## Repository layout

```
apps/demo               single-player demo (Svelte, Vite)
games/conquest/rules    Lanternreach rules: pure, deterministic TypeScript with no dependencies
games/conquest/bots     heuristic bots
games/conquest/RULES.md the rules, in the game's own terms
tools/sim               headless simulator and balance report
specs/                  one folder per feature: specification, plan, research, data model, contracts
.specify/               Spec Kit templates, scripts and the project constitution
.claude/skills/         Spec Kit commands for Claude Code
docs/ROADMAP.md         milestones, what can start now, decisions waiting for the owner
AGENTS.md               how agents and contributors claim, build, review and merge work
```

Planned and not yet present: `apps/server`, `apps/worker`, `apps/web`, and `packages/` (engine, protocol, db, platform, api-client, ui-kit, games-registry).

## Specifications

The project follows [GitHub Spec Kit](https://github.com/github/spec-kit). The principles every plan is checked against are in the [constitution](.specify/memory/constitution.md).

| # | Feature | Milestone |
|---|---|---|
| [001](specs/001-foundation/spec.md) | Foundation: workspaces, CI, containers, backups | M0 |
| [002](specs/002-engine-core/spec.md) | Engine core: game contract, match state machine, reference game | M1 |
| [003](specs/003-accounts-profiles/spec.md) | Accounts and public profiles | M2 |
| [004](specs/004-live-play/spec.md) | Live play: rooms, clocks, reconnect, spectators | M3 |
| [005](specs/005-competitive-play/spec.md) | Competitive play: matchmaking, ratings, history, leaderboards | M4 |
| [006](specs/006-social/spec.md) | Social: friends, chat, presence, notifications, badges | M5 |
| [007](specs/007-safety-moderation/spec.md) | Safety and moderation, load targets | M6 |
| [008](specs/008-lanternreach/spec.md) | Lanternreach as the first game on the platform | M7 |

The platform is built in that order, before the game is polished; [the roadmap](docs/ROADMAP.md) says what can start now and what waits. Anyone building here, person or agent, starts with [AGENTS.md](AGENTS.md). Each feature folder holds `spec.md` (what and why), `plan.md` (how), `research.md`, `data-model.md`, `contracts/` and `quickstart.md`. Task lists (`tasks.md`) exist for 001, 002 and 008; the others get theirs when their turn comes, with `/speckit-tasks`.

With Claude Code opened in this folder, the Spec Kit commands are available as `/speckit-specify`, `/speckit-clarify`, `/speckit-plan`, `/speckit-tasks`, `/speckit-analyze` and `/speckit-implement`.

## Stack

TypeScript throughout. Planned for the platform: Bun with Node as the maintained fallback, Hono, PostgreSQL with Drizzle, Redis, Better Auth, SvelteKit, and Docker Compose on a single VPS. Today's code uses Bun workspaces with Node 24 supported.

## Rights

Private repository, licensed under the MIT licence (see [LICENSE](LICENSE); Mihailo's decision of 2026-12-18). The licence covers the code and documentation; it grants no right to the names CHOSEN8 and Lanternreach. All game content is original work, and those names have not been checked for trademark conflicts yet.
