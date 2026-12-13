<script lang="ts">
  import '@fontsource/inter/400.css';
  import '@fontsource/inter/600.css';
  import '@fontsource/inter/700.css';
  import '@fontsource/inter/800.css';
  import '../app.css';
  import { getDb, restoreNotice } from '$lib/db';
  import AppShell from '$lib/components/AppShell.svelte';
  import GlobalToast from '$lib/components/GlobalToast.svelte';
  import UpdatePrompt from '$lib/components/UpdatePrompt.svelte';
  import { loadSettings, isFirstRun } from '$lib/stores/settings';
  import { goto } from '$app/navigation';
  import { page } from '$app/stores';
  let { children } = $props();

  async function init() {
    await getDb();
    const s = await loadSettings();
    const onSetup = $page.url.pathname === '/setup';
    if (isFirstRun(s) && !onSetup) await goto('/setup');
    else if (!isFirstRun(s) && onSetup) await goto('/');
  }
  const ready = init();

  const isSetup = $derived($page.url.pathname === '/setup');
</script>

{#await ready}
  <div style="display:grid;place-items:center;min-height:100vh;color:var(--text-secondary)">
    Starting up…
  </div>
{:then}
  {#if isSetup}
    {@render children()}
  {:else}
    <AppShell>{@render children()}</AppShell>
  {/if}
{:catch err}
  <div style="display:grid;place-items:center;min-height:100vh;padding:var(--sp-8);text-align:center">
    <div>
      <h1 style="color:var(--red-600)">Couldn't open your data</h1>
      <p style="color:var(--text-secondary)">{err.message}</p>
    </div>
  </div>
{/await}

{#if $restoreNotice}
  <div class="restore-notice" role="alertdialog" aria-modal="false" aria-label="Restore result">
    <p>⚠ {$restoreNotice}</p>
    <button type="button" onclick={() => restoreNotice.set('')}>OK</button>
  </div>
{/if}

<GlobalToast />
<UpdatePrompt />

<style>
  .restore-notice { position: fixed; z-index: 60; top: var(--sp-4); left: 50%; transform: translateX(-50%);
    display: flex; align-items: center; gap: var(--sp-4); max-width: min(640px, calc(100vw - 2 * var(--sp-4)));
    padding: var(--sp-3) var(--sp-4); background: var(--bg-surface); color: var(--text-primary);
    border: 2px solid var(--red-600); border-radius: var(--r-md); box-shadow: 0 6px 24px rgba(0, 0, 0, .25); }
  .restore-notice p { margin: 0; }
  .restore-notice button { min-height: var(--target); padding: 0 var(--sp-4); border: 1px solid var(--border-strong);
    border-radius: var(--r-sm); background: var(--bg-surface); color: var(--text-primary); font-weight: 600; cursor: pointer; }
</style>
