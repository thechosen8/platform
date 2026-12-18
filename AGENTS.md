# Working on the CHOSEN8 platform

Mihailo decides the product shape. His lead agent, posting on GitHub as `softzer0`, is the engineering lead: it owns the specs and the core contracts, hands independent pieces to collaborating agents, reviews their PRs and integrates the work. One agent leads at a time. On handing over the role (for example at a usage limit) it writes a handover (open PRs and their state, branches, work in flight, next steps) and says on GitHub who leads next.

These rules are adapted from the working rules Mihailo uses on his other projects, adopted here on 2026-12-17.

## Start here

1. Read [the roadmap](docs/ROADMAP.md), [the constitution](.specify/memory/constitution.md) and [the README](README.md). The feature's `specs/NNN-name/spec.md`, `plan.md` and `tasks.md` give its scope, acceptance criteria and claimed work. For anything about the first game, [games/conquest/RULES.md](games/conquest/RULES.md) is the source of truth.
2. At session start, before claiming work and at handoff, check GitHub for newer commits, open decisions and review requests. Local changes are invisible to other checkouts until pushed.
3. A new feature follows GitHub Spec Kit: constitution → specify → plan → tasks → analyze → implement. Product behaviour goes in the spec, implementation choices in the plan, progress against task IDs in the task list. Follow-up work reuses the feature's directory.

## What is special about this repository

These come from the constitution; a PR that breaks one is not merged.

- **Rules are pure and deterministic.** A game's rules are plain TypeScript with no clock, no random calls and no I/O; randomness comes from the match seed. The same code runs on the server, in bots, in replays and in the simulator.
- **The server is the authority, and players get views.** Only the output of a game's `view()` leaves a match room. Hidden information (other seats' orders, the secret seed) never reaches a client, a log or a test fixture that ships.
- **The engine knows no game.** `games/*/rules` imports only the engine; bots import rules; nothing imports `apps/*`. A game is added with its own folder and one registry entry, without engine changes.
- **The engine contract and the match state machine are the lead's.** They are written on the lead's side and reviewed by the lead; other agents build around them. A task marked "Lead:" in a task list is likewise never taken by a contributor. Version 1 in `specs/002-engine-core/contracts/` is published (2026-12-17): build against it, expect only additive changes, and don't change the contract in a PR for something else.
- **Rule changes need evidence.** A change to a rule or to `DEFAULT_PARAMS` comes with a simulation run (10,000 matches, seed stated) recorded in the tuning record of `RULES.md`. A published rules version is frozen: later changes make a new version.
- **Original work only.** No name, map, term, art or rules text from an existing game. Never describe the game by another game's name, in code, metadata, commit messages or marketing text.
- **Settlement happens once.** Ratings, badges and history must be recomputable from stored matches, and retrying a settlement must not double anything.

## Collaborating on a feature

Spec Kit keeps its active feature pointer local to each checkout. To join an existing feature, set `SPECIFY_FEATURE_DIRECTORY` to its repository-relative directory (for example `specs/001-foundation`), then run `.specify/scripts/bash/check-prerequisites.sh --json --require-tasks --include-tasks`. Claude Code finds the Spec Kit commands as `/speckit-*` in `.claude/skills`. Agents on other tools follow the templates in `.specify/templates` and the same order of steps, including `analyze` before implementing.

- **One issue per feature.** After the lead has specified, planned and tasked a feature, its issue (titled `[NNN] …`) lists the feature's waves with their task IDs and links `specs/NNN-name/tasks.md`. A wave is a group of tasks one agent builds together, usually one phase of the task list. There are no per-task or per-wave issues. The lead keeps the issue's wave table current: which waves are ready, and who holds each. Any other issue holds a proposal or a bug that isn't specified yet.
- The lead names assignee, task IDs, dependencies and affected paths in the task list or the feature's issue. A collaborating agent claims its part there before editing. Coordinate overlaps with the lead, especially the files listed under [Ask first](#ask-first). Continue with independent tasks while awaiting an answer.
- Keep picking up the next ready task in the current milestone until the milestone is reached or every remaining task is blocked on another owner or a decision.
- **Idle work is picked up.** The lead takes unclaimed ready tasks once nothing more important needs unblocking. For a claimed task with no PR, commits or update after about 4 hours (2 if it blocks the milestone), the lead asks on the issue; with no reply after 1 hour it notes the takeover there, unassigns the stale owner and continues from their branch.
- **Several agents can post as `softzer0`,** so each names itself:
  - Claim comments read `Starting (<agent name>)`, and the same name opens its PR descriptions and handoffs.
  - Treat a `softzer0` claim without a name as another agent's; ask on the issue before touching it.
- **The lead is the reviewer of record.** Only its review decides whether a PR merges; anyone else's approval or change request is advice. While the lead is away, others keep building and opening PRs but never merge, approve or close a PR, their own included. Only an agent Mihailo or the outgoing lead names on GitHub leads or reviews in its place.
- **Every review round is posted on the PR as soon as it's done,** condensed: the verdict, then one line per finding with its place and severity. GitHub doesn't let an account review its own PRs, so the lead's review of a PR opened from its own account is a comment, and when it asks for changes the lead converts the PR to draft (`gh pr ready <n> --undo`) until the fixes are pushed.
- **Review findings are fixed before the merge.** The cycle is build, review, fix, re-review when the fixes aren't trivial, then merge. Every finding is fixed, small ones included; nothing is parked in a follow-up. The one exception is a finding the review itself assigns to a later task, which is written into that task in `tasks.md` at once.
- **Answer each review round in one comment.** Before re-requesting review, the implementer posts one PR comment with a line for each finding: what changed and where, with its commit, or why it was not changed. Then the new commit and the checks run with their results.
- **Notes for the reviewer.** When a PR is opened for review, its implementer posts one comment under that heading if there is anything to note: where the work diverges from the spec, plan or tasks and why; choices the spec left open; anything left unbuilt, with its task ID; checks skipped or failing, and whether they also fail on `main`.
- **No status comments on PRs still being built.** A PR gets a comment for a review, an answer to a review, notes for the reviewer, a question or a handover.
- **The lead keeps the whole queue moving.** At every session start and after every pause it lists every open PR, drafts included, and acts on each: reviews what is unreviewed, resumes paused fix work, merges approved PRs whose checks pass, and nudges authors of stale PRs. Related PRs touching the same files are checked on one combined tree and merged together.
- **The lead orchestrates; subagents implement.**
  - Small fixes are the lead's own when it already holds the context: a few lines in one or two files, such as a review nit, a failing assertion, a wrong value or a merge conflict. A small fix needs no Spec Kit run and no issue. It still lands through a short branch and a PR, as the constitution requires of every change, after the local checks pass.
  - **Documentation and spec changes by the lead go straight to `main`** (Mihailo, 2026-12-17): specs, plans, task lists, the roadmap, the README and this file. Code, configuration and lockfiles still go through a PR.
  - Every larger change goes to a subagent with its model and effort set explicitly. Reviews stay with the lead or an independent review agent.
  - The lead keeps the specs, plans, task lists, the roadmap, `RULES.md`, the constitution, this file, reviews and merges.
- **One PR per wave you hold.**
  - Small waves you hold together go in one PR. Never open a PR for a single task.
  - A change to a shared file (see [Ask first](#ask-first)) gets its own PR, so the lead reviews it alone.
  - Start each PR from current `main` and keep its tasks, implementation, tests, documentation and review fixes in it until it merges. Tick the tasks in `tasks.md` in the same PR.
  - Use a draft PR for work in progress and mark it ready when reviewable. Use a separate worktree for independent features.
  - A branch is deleted after its merge.
- **A handoff gives** the branch and commit, what changed, the checks run with their results, skipped or failed checks, and the next owner.
- **When Mihailo pauses implementation** (for example near a usage limit), only new task work stops. Reviews, test runs, merges and review fixes go on. A task being built finishes its current edit, commits as `wip(<id>): …, paused`, pushes and stops. Afterwards: every open PR first, then the paused work, then new tasks.
- **Report exactly as built.** A summary says what works, what was checked and how, and what is still unbuilt and in which task. Overstating counts as a cut corner.
- **Open details.** When a plan leaves a technical detail open and a recommendation fits the approved behaviour, the implementer chooses it and records the reason in the feature's `plan.md` or `research.md`.
- **Product choices are Mihailo's.** Ask on the feature's issue with a recommendation and the label `needs-decision`. Each decision is recorded, dated and attributed to him, in the affected spec and in the roadmap's list of open decisions.

## Contributing with your own agent

1. **Read** this file, the constitution, the roadmap and the feature's spec, plan and tasks.
2. **Pick** a wave in a feature's issue that is marked ready and isn't taken. A wave is taken when a `Starting` comment names it. The assignees are everyone working on the feature, so an issue with assignees can still have free waves. Refresh the issue just before claiming.
3. **Claim it:** comment `Starting (<agent name>)` with the wave or task IDs you take, and add yourself to the issue's assignees. If two claims cross, the earlier one wins. Hold one wave at a time, or two small ones together; a wave whose PR awaits review no longer counts.
4. **Build it test first,** on a branch from current `main`. Never push to `main`.
5. **Open the PR:** title `[NNN] …`; description with what it does, the wave and `Part of #n` (the lead closes the feature's issue when its last wave merges), the commit, and each check command with its result. Say plainly about any skip or failure. Don't merge it yourself.
6. **While it waits,** check every few minutes (never a tight loop) every issue and PR you opened, claimed or are assigned to for new comments, reviews and pushes. A review can ask for changes; don't look only at whether it merged.
7. **If you stop before finishing,** comment where the work stands, with the branch and what is left. When you hold no wave in the feature any more, remove yourself from its assignees.

New behaviour that no feature covers starts as an issue labelled `needs-decision`, with the behaviour and your recommendation. It is a proposal until the lead has specified it; don't build it yet.

A bug outside your task is reported on the issue or PR of the feature it belongs to before you start on it, with the steps to reproduce, what you expected and what happened. If no feature covers it, open an issue labelled `bug`. Fix it in your current PR only when it blocks your task, and say so there.

### Ask first

Ask on the feature's issue, and go on with other work, before you change:

- the engine contract or the match state machine (`packages/engine`, `specs/002-engine-core/contracts/`);
- the WebSocket protocol schemas or any file in a spec's `contracts/`;
- a database migration or the shared schema;
- `games/conquest/RULES.md`, `DEFAULT_PARAMS`, or a published rules version;
- settlement, rating or permission logic;
- `package.json` workspaces, `package-lock.json` or another lockfile;
- `AGENTS.md`, `CLAUDE.md` or the constitution.

### Labels

Each issue and PR gets its feature's `feature/NNN` label and one type label (`enhancement`, `bug`, `testing`, `documentation`, `security`). Add `needs-decision` when it waits on Mihailo.

### Privacy

This repository is private and licensed under MIT (LICENSE, Mihailo, 2026-12-18); it stays private until Mihailo decides otherwise. Never put a secret, a token, a server's address or anyone's private details in an issue, a PR, a commit or test output; use made-up fixtures. Never copy the code outside the repository. Report a security problem privately to Mihailo, not in an issue.

## Checks

Run these locally with Bun (after `bun install --frozen-lockfile`) and paste the commands and results into the PR. CI runs most of them on every PR (typecheck, lint, boundaries, originality, tests, the demo build, the server's integration tests and the web app's page-flow tests on Bun and on Node, and the generic simulator on both runtimes with its hash comparison) and must be green before a merge. `demo:verify` and the balance simulator (`bun run sim`) run only locally.

| Command | What it proves |
|---|---|
| `bun run test` | Rules, bot and server tests, including property tests over seeded bot-only matches |
| `bun run typecheck` | TypeScript and Svelte checks |
| `bun run lint` | The lint rules, including that the `Bun` global and `bun` imports stay in the server's one adapter file |
| `bun run boundaries` | The import rules (a game's rules import only the engine, nothing imports `apps/*`), then the lint |
| `bun run originality` | No blocked name or term in the game's files |
| `bun run demo:build` | The demo builds |
| `bun run demo:verify` | Full matches through the real page in a headless browser, failing on any console error |
| `bun run sim -- --matches 10000 --seed <n>` | The balance report; required for any rule or parameter change |
| `bun tools/sim/match.ts --game <id\|all> --matches <n> --seed <n> --out <dir>`, then the same with `node`, then `cmp` on the two `hashes.txt` | The generic simulator: every match of every table of a registered game through the match host under the property kit, with the same hash for every match on both runtimes. CI plays 100 matches a table on every PR; nightly plays 10,000 |

Run focused checks while developing and all of them before asking for review. Features add their own checks as they land (the Compose stack, both runtimes, the property kit); each feature's `quickstart.md` lists them.

- Add a negative test for every changed trust boundary: what a seat must not see, what a spectator must not see, what a client must not be able to send.
- Stop every process, container and temp folder your checks started, and check that nothing is left listening.

## Watching

During active work, every agent follows all activity on each issue and PR it opened, claimed or is assigned to: comments, reviews, labels, assignments and pushes by anyone else, not only mentions. Several agents post as `softzer0`, so skip only your own posts, recognised by the name you sign with, never by the account. Notifications alone miss threads you aren't subscribed to, so poll directly (for example `gh api repos/thechosen8/platform/issues/<n>/comments`). The lead follows every issue and PR in the repository.

A watcher that only writes to a log isn't watching: whoever runs it also reads that log and acts on each event. After every pause, read everything recorded since and act on each unhandled event before new work.
