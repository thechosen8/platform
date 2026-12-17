<script lang="ts">
  import Opening from './shell/Opening.svelte';
  import MatchScreen from './shell/MatchScreen.svelte';
  import { MatchSession, newSeed } from './game/session.svelte.ts';
  import type { Mode } from './game/session.svelte.ts';

  let session: MatchSession | null = $state(null);

  function start(mode: Mode, seed: number = newSeed()): void {
    session?.dispose();
    session = new MatchSession(mode, seed);
    window.scrollTo(0, 0);
  }

  function leave(): void {
    session?.dispose();
    session = null;
  }

  function restart(newSky: boolean): void {
    if (!session) return;
    start(session.mode, newSky ? newSeed() : session.seed);
  }
</script>

{#if session}
  {#key session}
    <MatchScreen {session} onleave={leave} onrestart={restart} />
  {/key}
{:else}
  <Opening onplay={() => start('play')} onwatch={() => start('watch')} />
{/if}
