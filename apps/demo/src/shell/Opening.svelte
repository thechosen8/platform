<script lang="ts">
  import { DEFAULT_PARAMS, createMatch, resolveTide } from '@chosen8/conquest-rules';
  import { botOrders } from '@chosen8/conquest-bots';
  import {
    BELLS,
    Board,
    GUILDS,
    SEATS,
    Sigil,
    SoundToggle,
    dimScoresNothing,
    numberWord,
    tidesIn,
    tollOn,
  } from '@chosen8/conquest-ui';

  interface Props {
    muted: boolean;
    ontogglesound: () => void;
    onplay: () => void;
    onwatch: () => void;
  }
  let { muted, ontogglesound, onplay, onwatch }: Props = $props();

  // A few Tides of a bot match, so the sky on the cover is already lit.
  const HERO_SEED = 20261217;
  function litSky() {
    let s = createMatch(HERO_SEED);
    for (let i = 0; i < 5; i++) s = resolveTide(s, botOrders(s, ['balanced', 'expander', 'cautious', 'balanced', 'expander', 'cautious', 'balanced', 'expander'])).state;
    return s;
  }
  const hero = litSky();
  const P = DEFAULT_PARAMS;
</script>

<div class="opening">
  <div class="sound-bar">
    <SoundToggle {muted} ontoggle={ontogglesound} />
  </div>
  <div class="sky" aria-hidden="true">
    <Board map={hero.map} seed={hero.seed} viewSeat={0} me={null} shards={hero.shards} label="A lit sky" />
  </div>

  <section class="card" aria-labelledby="title">
    <p class="eyebrow caps">A strategy game for {numberWord(SEATS)} lantern guilds</p>
    <h1 id="title">Lantern<span>reach</span></h1>
    <p class="premise">The sky has broken into floating shards. Eight lantern guilds race to light them, and every second Tide a Bell counts the light each guild holds.</p>

    <h2 class="caps">How it plays</h2>
    <ol class="how">
      <li><b>Every guild gives orders at once</b>, in secret, then a Tide resolves.</li>
      <li><b>Kindle</b> spends your income on sparks for your shards.</li>
      <li><b>Drift</b> sends sparks along a link; the biggest force takes the shard.</li>
      <li><b>Brace</b> fortifies a shard for one Tide against attack.</li>
      <li>At each of {numberWord(BELLS)} <b>Bells</b> your <b>lit</b> shards score Glow{dimScoresNothing(P) ? '; a Dim shard, at 0 sparks, scores nothing' : ''}.</li>
      {#if tollOn(P)}
        <li>Then the <b>toll</b>: each lit shard gives light to the Bell, so keeping a wide holding lit has a cost.</li>
      {/if}
    </ol>

    <div class="actions">
      <button class="btn primary big" onclick={onplay}>Play</button>
      <button class="btn big" onclick={onwatch}>Watch a match</button>
    </div>
    <p class="foot">You lead the Tidelamp guild against {numberWord(SEATS - 1)} bots, over {numberWord(tidesIn(P))} Tides.</p>

    <ul class="guilds" aria-label="The guilds">
      {#each GUILDS as g, seat (seat)}
        <li style="--c:{g.color}">
          <Sigil {seat} standalone size={16} />
          <span>{g.name}</span>
        </li>
      {/each}
    </ul>
  </section>
</div>

<style>
  .opening {
    position: relative;
    min-height: 100dvh;
    display: grid;
    grid-template-columns: minmax(0, 1.1fr) minmax(360px, 520px);
    align-items: center;
    gap: clamp(1rem, 4vw, 4rem);
    padding: clamp(1rem, 4vw, 3.5rem);
    overflow: hidden;
  }
  .sound-bar {
    position: absolute;
    top: 1rem;
    right: 1rem;
    z-index: 4;
  }
  .sky {
    grid-column: 1;
    grid-row: 1;
    aspect-ratio: 1;
    max-height: calc(100dvh - 4rem);
    justify-self: center;
    width: 100%;
    opacity: 0.95;
    mask-image: radial-gradient(closest-side, #000 82%, transparent 100%);
    @media (prefers-reduced-motion: no-preference) {
      animation: drift-in 1.6s ease-out both;
    }
  }
  @keyframes drift-in {
    from {
      opacity: 0;
      scale: 0.96;
    }
  }
  .card {
    grid-column: 2;
    grid-row: 1;
    position: relative;
    padding: 2.2rem 2.2rem 1.8rem;
    border-radius: 4px;
    background:
      linear-gradient(180deg, rgb(29 26 60 / 0.9), rgb(19 17 40 / 0.94));
    border: 1px solid var(--rule);
    box-shadow:
      0 0 0 6px rgb(13 12 32 / 0.6),
      0 0 0 7px var(--rule),
      0 30px 80px -30px #000;
    @media (prefers-reduced-motion: no-preference) {
      animation: rise 0.9s 0.2s ease-out both;
    }
  }
  @keyframes rise {
    from {
      opacity: 0;
      translate: 0 12px;
    }
  }
  .eyebrow {
    margin: 0 0 0.4rem;
    font-size: 0.95rem;
  }
  h1 {
    font-size: clamp(3rem, 6vw, 4.6rem);
    line-height: 0.95;
    color: var(--gold-hi);
    letter-spacing: -0.01em;
    text-shadow: 0 0 36px rgb(235 190 90 / 0.35);
  }
  h1 span {
    font-style: italic;
    color: var(--gold);
  }
  .premise {
    font-size: 1.12rem;
    color: var(--text);
    margin: 0.9rem 0 1.4rem;
    max-width: 34em;
  }
  h2 {
    font-size: 1.05rem;
    margin-bottom: 0.4rem;
  }
  .how {
    margin: 0 0 1.6rem;
    padding: 0;
    list-style: none;
    counter-reset: how;
    display: grid;
    gap: 0.35rem;
  }
  .how li {
    counter-increment: how;
    position: relative;
    padding-left: 2rem;
    color: var(--text-2);
  }
  .how li::before {
    position: absolute;
    left: 0;
    top: 0.1rem;
    content: counter(how, upper-roman);
    font-family: var(--font-display);
    color: var(--gold);
    font-size: 0.95rem;
    padding-top: 0.05rem;
  }
  .how b {
    color: var(--text);
    font-weight: 700;
  }
  .actions {
    display: flex;
    gap: 0.75rem;
    flex-wrap: wrap;
  }
  .big {
    white-space: nowrap;
    font-size: 1.1rem;
    padding: 0.55em 1.6em;
    min-block-size: 48px;
  }
  .foot {
    font-size: 0.92rem;
    color: var(--text-3);
    margin: 0.9rem 0 1.2rem;
  }
  .guilds {
    list-style: none;
    margin: 0;
    padding: 0.9rem 0 0;
    border-top: 1px solid var(--rule);
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 0.4rem 0.6rem;
    font-size: 0.88rem;
    color: var(--text-2);
  }
  .guilds li {
    display: flex;
    align-items: center;
    gap: 0.35rem;
  }

  @media (width < 900px) {
    .opening {
      grid-template-columns: 1fr;
      align-items: start;
      padding: 0 1rem 2rem;
    }
    .sky {
      grid-row: 1;
    }
    .card {
      grid-column: 1;
      grid-row: 2;
      padding: 1.3rem 1.25rem 1.3rem;
      display: flex;
      flex-direction: column;
    }
    /* On a phone the actions come right after the premise, above the fold. */
    .actions {
      order: 1;
      margin-bottom: 1.4rem;
    }
    .actions .big {
      flex: 1;
    }
    .premise {
      margin-bottom: 1.1rem;
    }
    h2,
    .how,
    .foot,
    .guilds {
      order: 2;
    }
    .sky {
      max-width: 400px;
      margin-bottom: -6.5rem;
    }
  }
  @media (width < 420px) {
    .guilds {
      grid-template-columns: repeat(2, 1fr);
    }
  }
</style>
