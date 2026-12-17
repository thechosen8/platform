<script lang="ts">
  // Two lobbies on one page, for the test that their ids differ.
  import type { LobbyState } from '@chosen8/protocol';
  import Lobby from '../../src/match/Lobby.svelte';

  let { lobby }: { lobby: LobbyState } = $props();
  const nothing = (): void => undefined;
</script>

{#each [0, 1] as n (n)}
  <Lobby {lobby} onseat={nothing} onleave={nothing} onbot={nothing} onremove={nothing} onstart={nothing} />
{/each}
