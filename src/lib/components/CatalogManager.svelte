<script lang="ts">
  import { fitToText, showFullValueIfCut, withoutExample } from '$lib/ui/fullValue';
  import { onMount } from 'svelte';
  import { getDb } from '$lib/db';
  import { listEntries, addEntry, renameEntry, setActive, deleteEntryIfUnused, type CatalogTable, type CatalogEntry } from '$lib/db/catalog-repo';
  import BigButton from './BigButton.svelte';
  import { runCatalogAdd, runCatalogRename, runCatalogToggle, runCatalogDelete } from './catalogManagerActions';

  interface Props {
    table: CatalogTable;
    title: string;
    noun: string;
    helper: string;
    addLabel: string;
    examples: string;
  }

  let { table, title, noun, helper, addLabel, examples }: Props = $props();

  let loaded = $state(false);
  let entries = $state<CatalogEntry[]>([]);
  let newName = $state('');
  let note = $state('');

  async function loadEntries() { return listEntries(await getDb(), table); }
  async function refresh() { entries = await loadEntries(); }
  onMount(async () => { await refresh(); loaded = true; });

  async function add() {
    const name = newName.trim();
    if (!name) return;
    const result = await runCatalogAdd({
      table, noun, entries, name,
      add: async (nextName) => { await addEntry(await getDb(), table, nextName); },
      refresh: loadEntries,
    });
    entries = result.entries;
    note = result.note;
    if (result.added) newName = '';
  }
  async function rename(id: number, name: string) {
    const result = await runCatalogRename({
      table, noun, entries, id, name,
      rename: async (entryId, nextName) => renameEntry(await getDb(), table, entryId, nextName),
      refresh: loadEntries,
    });
    entries = result.entries;
    note = result.note;
  }
  async function toggle(e: CatalogEntry) {
    const result = await runCatalogToggle({
      table, noun, entries, entry: e,
      setActive: async (entryId, active) => setActive(await getDb(), table, entryId, active),
      refresh: loadEntries,
    });
    entries = result.entries;
    note = result.note;
  }
  async function del(e: CatalogEntry) {
    const result = await runCatalogDelete({
      table, noun, entries, entry: e,
      remove: async (entryId) => deleteEntryIfUnused(await getDb(), table, entryId),
      setActive: async (entryId, active) => setActive(await getDb(), table, entryId, active),
      refresh: loadEntries,
    });
    entries = result.entries;
    note = result.note;
  }
</script>

<h1>{title}</h1>
<p class="helper">{helper}</p>

<div class="add">
  <input aria-label={`Add ${noun}`} placeholder={withoutExample(addLabel)} bind:value={newName} onkeydown={(e) => e.key === 'Enter' && add()} />
  <BigButton onclick={add}>Add</BigButton>
</div>

<p class="note" class:visible={note !== ''} role="status" aria-live="polite">{note}</p>

{#if loaded && entries.length === 0}
  <p class="empty">Nothing here yet — add your first one above (e.g. {examples}).</p>
{:else}
  <ul>
    {#each entries as e (e.id)}
      <li class:inactive={!e.active}>
        <input aria-label={`Rename ${noun} ${e.name}`} class="name" value={e.name} use:fitToText={e.name} onmouseenter={showFullValueIfCut} onblur={(ev) => rename(e.id, (ev.currentTarget as HTMLInputElement).value)} />
        <span class="acts">
          <button aria-label={`${e.active ? 'Deactivate' : 'Activate'} ${noun} ${e.name}`}
            class="toggle" class:on={e.active} onclick={() => toggle(e)}>{e.active ? '● Active' : 'Inactive'}</button>
          <button aria-label={`Delete ${noun} ${e.name}`} class="del" onclick={() => del(e)}>Delete</button>
        </span>
      </li>
    {/each}
  </ul>
{/if}

<style>
  h1 { font-size: var(--fs-xl); font-weight: 700; margin: 0 0 var(--sp-1); }
  .helper { color: var(--text-secondary); margin: 0 0 var(--sp-6); }
  .add { display: flex; gap: var(--sp-3); margin-bottom: var(--sp-4); max-width: min(100%, calc(560px * var(--fs-scale))); }
  .add input { flex: 1; min-width: 0; height: var(--input-h); padding: 0 14px; font-size: var(--fs-base); border: 1px solid var(--border); border-radius: var(--r-sm); background: var(--bg-surface); }
  .note { background: var(--amber-50); color: var(--amber-600); padding: var(--sp-3) var(--sp-4); border-radius: var(--r-sm); max-width: min(100%, calc(560px * var(--fs-scale))); }
  .note:not(.visible) { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
  .empty { color: var(--text-secondary); }
  /* Wide enough for a long name on one line; a name's box starts as wide as the name (see `fitToText`). */
  ul { list-style: none; margin: 0; padding: 0; max-width: min(100%, calc(820px * var(--fs-scale))); }
  /* The name takes what the two buttons leave; when that is too little for a name (a small window,
     large text) the buttons move to a line of their own instead of off the edge. */
  li { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-1) var(--sp-3); min-height: var(--input-h); padding: var(--sp-1) 0; border-bottom: 1px solid var(--border); }
  li.inactive .name { color: var(--text-muted); text-decoration: line-through; }
  .name { flex: 1 1 auto; min-width: 0; height: var(--target); padding: 0 12px; font-size: var(--fs-base); border: 1px solid transparent; border-radius: var(--r-sm); background: transparent; }
  .name:hover, .name:focus { border-color: var(--border); background: var(--bg-surface); }
  .acts { flex: none; display: flex; gap: var(--sp-3); margin-left: auto; }
  .toggle, .del { min-height: var(--target); padding: 0 var(--sp-4); white-space: nowrap; border: 1px solid var(--border-strong); background: var(--bg-surface); border-radius: var(--r-sm); font-size: var(--fs-sm); font-weight: 600; cursor: pointer; }
  .toggle { color: var(--text-secondary); }
  .toggle.on { color: var(--green-600); border-color: var(--green-600); }
  .del { color: var(--red-600); border-color: transparent; }
  .del:hover { border-color: var(--red-600); }
</style>
