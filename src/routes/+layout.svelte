<script lang="ts">
  import '@fontsource/inter/400.css';
  import '@fontsource/inter/600.css';
  import '@fontsource/inter/700.css';
  import '@fontsource/inter/800.css';
  import '../app.css';
  import { dismissRestoreDone, getDb, restoreDone, restoreNotice, restoreWaiting } from '$lib/db';
  import AppShell from '$lib/components/AppShell.svelte';
  import GlobalToast from '$lib/components/GlobalToast.svelte';
  import UpdatePrompt from '$lib/components/UpdatePrompt.svelte';
  import { loadSettings, isFirstRun } from '$lib/stores/settings';
  import { goto } from '$app/navigation';
  import { page } from '$app/stores';
  import { tick } from 'svelte';
  let { children } = $props();

  async function init() {
    await getDb();
    const s = await loadSettings();
    const onSetup = $page.url.pathname === '/setup';
    if (isFirstRun(s) && !onSetup) await goto('/setup');
    else if (!isFirstRun(s) && onSetup) await goto('/');
  }
  const ready = init();
  /** True once the data has been opened: what happened to it is said over the app, not over a screen that could not open it. */
  let opened = $state(false);
  void ready.then(() => { opened = true; }, () => {});

  const isSetup = $derived($page.url.pathname === '/setup');

  /** Close a restore message. Focus must not be left on a button that is no longer there. */
  async function dismiss(event: MouseEvent, close: () => void) {
    const hadFocus = document.activeElement === event.currentTarget;
    close();
    if (!hadFocus) return;
    await tick(); // the button is gone, or the next message's has taken its place
    const next = document.querySelector<HTMLElement>('.restore-notice button')
      ?? document.querySelector<HTMLElement>('nav a, main a, main button, main input, input, button, a');
    next?.focus();
  }
</script>

<!-- Both regions are always on the page, so that what appears in them is read out; and first on it,
     so that OK is the first stop for the Tab key and not the last. -->
<div role="alert">
  {#if opened && $restoreNotice}
    <div class="restore-notice">
      <p>⚠ {$restoreNotice}</p>
      <button type="button" onclick={(event) => dismiss(event, () => restoreNotice.set(''))}>OK</button>
    </div>
  {/if}
</div>
<div role="status">
  {#if opened && !$restoreNotice && $restoreDone}
    <div class="restore-notice done">
      <p>{$restoreDone}</p>
      <button type="button" onclick={(event) => dismiss(event, dismissRestoreDone)}>OK</button>
    </div>
  {/if}
</div>

{#if $restoreWaiting}
  <!-- Instead of the app, not over it: a restore is staged and will replace the data at the
       next start, so nothing more may be entered until the app has been closed and reopened. -->
  <div style="display:grid;place-items:center;min-height:100vh;padding:var(--sp-8);text-align:center" role="alert">
    <div style="max-width:560px">
      <h1>Close the app and open it again to finish the restore</h1>
      <p style="color:var(--red-600)">⚠ The app could not restart itself: {$restoreWaiting}</p>
      <p style="color:var(--text-secondary)">
        Your backup is ready and replaces the data in the app the next time it starts, if that is
        within the hour. After that, or if the app then still shows your old data, restore the backup
        again from Settings → Backups.
      </p>
    </div>
  </div>
{:else}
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
      <p style="color:var(--text-secondary)">{err instanceof Error ? err.message : String(err)}</p>
    </div>
  </div>
{/await}
{/if}

<GlobalToast />
<UpdatePrompt />

<style>
  .restore-notice { position: fixed; z-index: 60; top: var(--sp-4); left: 0; right: 0; width: fit-content; margin-inline: auto;
    display: flex; align-items: center; gap: var(--sp-4); max-width: min(640px, calc(100vw - 2 * var(--sp-4)));
    padding: var(--sp-3) var(--sp-4); background: var(--bg-surface); color: var(--text-primary);
    border: 2px solid var(--red-600); border-radius: var(--r-md); box-shadow: 0 6px 24px rgba(0, 0, 0, .25); }
  .restore-notice.done { border-color: var(--accent-strong); }
  .restore-notice p { margin: 0; }
  .restore-notice button { min-height: var(--target); padding: 0 var(--sp-4); border: 1px solid var(--border-strong);
    border-radius: var(--r-sm); background: var(--bg-surface); color: var(--text-primary); font-weight: 600; cursor: pointer; }
</style>
