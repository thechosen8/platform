# Lanternreach: originality review

This file is the originality checklist of the game (spec 008, User Story 6, requirements FR-030 to FR-038, research R8). It is re-run before the closed beta and again before public launch, and every run updates the status column with its date. It records what was checked and how, not legal advice; the trademark search (T057) and the lawyer's review of marketing wording (T058) are recorded here when they are done.

## How to run the text scan

```sh
npm run originality
```

`games/conquest/scripts/originality-scan.ts` reads every text file under `games/conquest`, `apps`, `packages/games-registry` (the registry entry, once it exists) and the README, skipping installed packages and build output, and searches them for the terms in `games/conquest/scripts/originality-blocklist.txt`. A term matches as a whole word, as written in the blocklist or in all capitals, so a name that is also an ordinary word is caught only as a name; a term marked `[any case]` is an invented name and matches in any case. A phrase matches across line breaks. Each hit is printed with its file, line and column, and the scan exits with code 1 if there is any. A line holding the marker `originality-allow`, followed by the reason (for example `// originality-allow: quotes a review`), is skipped; use it only for a legitimate use and say why. The blocklist holds other games' names and trademarks, their publishers and their distinctive terms; add a term there, one per line, when a review finds a new one. `npm test` runs the same scan over the repository, so a blocked term also fails the tests.

## Checklist

Status of the run on 2026-12-17, over the single-player demo, the rules and bots packages, RULES.md and the README. Store listings, advertising and the platform's game page do not exist yet; each is checked against this list when it is first written.

| Requirement | What is checked | How | Status (2026-12-17) |
|---|---|---|---|
| FR-030 No other party's trademark; no comparison with named games | Name, interface texts, metadata (`package.json` descriptions, page title and meta tags), keywords, listings, advertising, the registry entry | `npm run originality`; read the metadata and every listing before it is published | Scan: 0 hits in 61 files. The registry entry (`packages/games-registry`) does not exist yet and is scanned once it does. No listings or advertising yet |
| FR-031 Generic genre terms only | Every description of the game | Read the README, the demo's opening card and the package descriptions; the scan catches named games | The demo says "A strategy game for eight lantern guilds"; the README describes the game by its own rules; no "like" or "clone of" wording found |
| FR-032 Original map | Layout, number of regions and territories, names | Compare RULES.md "Map" with the best-known territory board (see [Map comparison](#map-comparison)) | Original: see below |
| FR-033 No dice, no attacker-and-defender dice look, no unit-type card sets, no card trade-in bonuses | Rules and every interface element | Read RULES.md and the demo's components | Resolution is deterministic ("No randomness", RULES.md "Resolution"); the game has no cards; the demo draws no dice |
| FR-034 The game's own glossary; no other game's terms | Every interface text against RULES.md "Terms" | The scan for other games' terms; a full glossary consistency review is task T056 | Scan: 0 hits. Glossary review open (T056) |
| FR-035 Rules text, help text, art, sigils, colours and typography made for this game; no trade dress imitation | Everything in the [asset provenance](#asset-provenance) list | Provenance recorded per asset | Rules and help text, sigils, colours and board art are written in this repository; the typefaces are third-party fonts under an open licence (not taken from any game). No piece or army imagery: guilds are shown as lanterns and sigils on a night sky |
| FR-036 Non-military theme | Theme and wording | Read RULES.md and the demo texts | The theme is lantern guilds, sparks, shards, Bells and Glow. Combat words the rules and demo use: "force", "attacking force", "defender", "battle", "attack", "Border clash". No armies, troops, soldiers or weapons. Whether "battle" and "attack" should give way to glossary terms is part of T056 |
| FR-037 Trademark search for the game name and CHOSEN8 before public launch | Markets where the platform is offered | External search (T057) | Not done. RULES.md marks the name "working title; name availability is unchecked". T057 also covers the eight guild names (below) and how close the working title and the lantern theme are to the published tile game whose title starts with "Lanterns" |
| FR-038 Lawyer review of comparison or genre wording in marketing | All marketing copy | Lawyer review (T058) | Not done; no marketing copy exists yet |

## Map comparison

The best-known territory board game uses a political world map: named real-world territories of unequal size, grouped into continents that give bonuses. Lanternreach's map (RULES.md "Map") has none of that:

- 48 unnamed shards: 8 Reaches of 5 shards (Haven, two wings, Hearth, Gate) around a central Heartring of 8. Shards are identified by their role, never by a place name.
- The layout has 8-fold rotational symmetry: one Reach layout, built from the match seed, is rotated to every seat, so all regions are the same size and shape.
- It is an abstract sky of floating islands joined by links, with no geography. The shard outlines are drawn per match from the map seed (`apps/demo/src/game/geometry.ts`).
- Region bonuses are the game's own (a complete, fully lit Reach; Heartring shards), set by RULES.md.

## Asset provenance

### Fonts

The demo self-hosts three typefaces through Fontsource packages, imported in `apps/demo/src/app.css` (Latin subset only). Licences were read from each installed package's `LICENSE` file and `package.json`.

| Typeface | Package (version) | Licence | Copyright notice in the licence file | Use in the demo | Files imported |
|---|---|---|---|---|---|
| IM Fell English | `@fontsource/im-fell-english` (5.3.1) | SIL Open Font License 1.1 | Google Inc. | `--font-display`: headings and the board's Bell numerals | `latin-400.css`, `latin-400-italic.css` |
| IM Fell English SC | `@fontsource/im-fell-english-sc` (5.3.1) | SIL Open Font License 1.1 | Google Inc. | `--font-caps`: small-capital labels | `latin-400.css` |
| Alegreya Sans | `@fontsource/alegreya-sans` (5.3.1) | SIL Open Font License 1.1 | Copyright 2013 The Alegreya Sans Project Authors (github.com/huertatipografica/Alegreya-Sans) | `--font-ui`: interface text and numbers | `latin-400.css`, `latin-500.css`, `latin-700.css`, `latin-800.css`, `latin-400-italic.css` |

None of the three licence files declares a Reserved Font Name. The OFL allows the fonts to be bundled and served with the game; it requires the copyright notice and the licence text to travel with redistributed font files, and forbids selling the fonts on their own. **Done (2026-12-17):** the three licence files, copied unchanged from the installed packages, are in `apps/demo/public/licenses/` (`OFL-im-fell-english.txt`, `OFL-im-fell-english-sc.txt`, `OFL-alegreya-sans.txt`). Vite copies them into the build, so they are served at `/licenses/` next to the font files; the build output was checked to hold all three, byte-identical to the packages' `LICENSE` files. The platform's web app must ship them the same way when it serves these fonts. The CSS also names system fallbacks (Iowan Old Style, Georgia, Gill Sans, Seravek); these are never shipped, only used if already on the player's device.

### Sigils

Eight guild sigils (wave, flame, crescent, sun, peak, leaf, bloom, star) are hand-written SVG path data in `apps/demo/src/game/guilds.ts` (`SIGILS`), drawn by `apps/demo/src/game/Sigil.svelte`. They are simple geometric motifs written for this game in this repository (first commit `7f55b89`); no icon set or outside artwork is used. The app icon is an inline SVG of two circles in `apps/demo/index.html`.

### Colours

Guild colours, also in `apps/demo/src/game/guilds.ts`, are lantern hues on a night sky, chosen for this game and checked with a colour-vision-deficiency validator against the sky colour `#15142E` (the file records the method and the worst adjacent pair, ΔE 10.7). Every guild also has a sigil and a name, so identity never depends on colour alone.

| Seat | Guild | Colour | Sigil |
|---|---|---|---|
| 0 | Tidelamp | `#62C6F2` | wave |
| 1 | Emberwick | `#F39A2E` | flame |
| 2 | Nightjar | `#4F72F5` | crescent |
| 3 | Sunmoth | `#F2E66A` | sun |
| 4 | Cinnabar | `#E0513F` | peak |
| 5 | Mossglow | `#22B98D` | leaf |
| 6 | Hollyhock | `#F5A6D6` | bloom |
| 7 | Starling | `#B27CF2` | star |

The interface palette (night sky, plum, teal, paper, gold) is defined as CSS custom properties in `apps/demo/src/app.css`; ink, gold and moonstone for the board are in `guilds.ts`. None imitates another territory game's trade dress: there are no coloured plastic pieces, only light.

### Typography

The type system pairs an old-style display face (IM Fell English, with its small-capital cut for labels) with a humanist sans for the interface (Alegreya Sans), set in `apps/demo/src/app.css`: 17 px base size (16 px below 760 px wide), line height 1.4, lining numerals. The choice and settings were made for this game; the typefaces are the licensed fonts above.

### Sound and opening theme

- **Provenance:** synthesised in this repository (`games/conquest/ui/src/sound/engine.ts`, `cues.ts`, `theme.ts`) directly in the browser via the Web Audio API; zero audio files, zero samples, and zero third-party audio libraries (FR-040).
- **Ear originality check (2026-12-18, FR-044, T092):** checked the opening theme ("Nocturne of the Eight Reaches") and every planning, playback, Bell, and match-end cue against well-known film and game scores. The opening theme is a broad 4/4 floating nocturne at 75 BPM in D Lydian (major with raised 4th, `Dmaj7 -> E/D -> F#m7 -> Gmaj7 -> Bm9 -> A6 -> Gmaj7 -> A13sus4`) using glass-lantern lyre arpeggios, a soft fifth choir pad, and a singing bell-tone melody — distinct in meter (4/4 rather than 3/4 waltz), mode (Lydian rather than harmonic minor), melody, and instrumentation from famous fantasy film scores, and completely non-military (no drums, brass marches, or martial fanfares, FR-036).

### Other art

- Board: shards, links, lanterns, glows and Bell effects are SVG drawn in code (`games/conquest/ui/src/Board.svelte`, `geometry.ts`) with gradients defined in the same component; the cut-paper shard outlines are generated from the map seed.
- Background: CSS gradients and a paper-grain texture generated by an SVG noise filter inline in `apps/demo/src/app.css`.
- The game ships no raster images, no audio files or samples, and no third-party artwork; all sound is synthesised in the browser from code in this repository. The one raster file in the repository, `docs/lanternreach-demo.png`, is a screenshot of the demo for the README.

## Records

- **Trademark search (FR-037, T057):** not yet done.
- **Lawyer review of marketing wording (FR-038, T058):** not yet done.
