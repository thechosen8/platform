<script lang="ts">
  import { createDefaultSoundEngine, ThemePlayer } from '@chosen8/conquest-ui';
  import Opening from './shell/Opening.svelte';
  import MatchScreen from './shell/MatchScreen.svelte';
  import { MatchSession, newSeed } from './game/session.svelte.ts';
  import type { Mode } from './game/session.svelte.ts';

  let session: MatchSession | null = $state(null);

  const reducedMotion =
    typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const sound = createDefaultSoundEngine();
  const theme = new ThemePlayer(sound, { reduced: reducedMotion });
  let muted = $state(sound.isMuted());

  $effect(() => {
    const unsub = sound.onChange((m) => {
      muted = m;
    });
    return () => {
      unsub();
      theme.dispose();
      sound.dispose();
    };
  });

  function unlockOnGesture(e: Event): void {
    const wasUnlocked = sound.isUnlocked();
    if (!wasUnlocked) sound.unlock();
    if (session !== null || sound.isMuted()) return;
    const target = e.target as Element | null;
    if (target?.closest('.actions, [data-sound]')) return;
    theme.start();
  }

  function toggleSound(): void {
    const nowMuted = sound.toggleMute();
    if (!nowMuted && session === null) theme.start();
  }

  /** A sky can be asked for by its seed: `?seed=<number>` (used by the browser check to repeat a run). */
  function seedFromUrl(): number | null {
    const raw = new URLSearchParams(window.location.search).get('seed');
    if (raw === null || !/^\d{1,10}$/.test(raw)) return null;
    const n = Number(raw);
    return n <= 0xffffffff ? n : null;
  }

  function start(mode: Mode, seed: number = seedFromUrl() ?? newSeed()): void {
    theme.stop();
    session?.dispose();
    session = new MatchSession(mode, seed);
    window.scrollTo(0, 0);
  }

  function leave(): void {
    sound.stopGroup('playback');
    sound.stopGroup('bell');
    session?.dispose();
    session = null;
    if (sound.isUnlocked() && !sound.isMuted()) theme.start();
  }

  function restart(newSky: boolean): void {
    if (!session) return;
    start(session.mode, newSky ? newSeed() : session.seed);
  }
</script>

<svelte:window onpointerdown={unlockOnGesture} onkeydown={unlockOnGesture} />

{#if session}
  {#key session}
    <MatchScreen {session} {sound} {muted} ontogglesound={toggleSound} onleave={leave} onrestart={restart} />
  {/key}
{:else}
  <Opening {muted} ontogglesound={toggleSound} onplay={() => start('play')} onwatch={() => start('watch')} />
{/if}
