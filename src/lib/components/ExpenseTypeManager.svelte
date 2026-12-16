<script lang="ts">
  import { fitToText, showFullValueIfCut, withoutExample } from '$lib/ui/fullValue';
  import { getDb } from '$lib/db';
  import type { CatalogEntry } from '$lib/db/catalog-repo';
  import {
    EXPENSE_TYPE_NAME_MAX,
    addExpenseType,
    deleteExpenseTypeIfUnused,
    listExpenseTypes,
    renameExpenseType,
    setExpenseTypeActive,
  } from '$lib/db/expense-type-repo';
  import { EXPENSE_CATEGORY_LABELS } from '$lib/expense/category';
  import type { ExpenseCategory } from '$lib/expense/types';
  import { onMount } from 'svelte';
  import BigButton from './BigButton.svelte';
  import { runCatalogAdd, runCatalogDelete, runCatalogRename, runCatalogToggle } from './catalogManagerActions';

  interface Props {
    category: ExpenseCategory;
    addLabel: string;
    examples: string;
  }

  let { category, addLabel, examples }: Props = $props();

  const table = 'expense_types' as const;
  const noun = 'expense type';
  const usedOn = 'saved expense reports';
  const title = $derived(EXPENSE_CATEGORY_LABELS[category]);

  let loaded = $state(false);
  let entries = $state<CatalogEntry[]>([]);
  let newName = $state('');
  let note = $state('');

  async function loadEntries(): Promise<CatalogEntry[]> {
    return (await listExpenseTypes(await getDb()))
      .filter((type) => type.category === category)
      .map(({ id, name, active }) => ({ id, name, active }));
  }
  onMount(async () => { entries = await loadEntries(); loaded = true; });

  async function add() {
    const name = newName.trim();
    if (!name) return;
    const result = await runCatalogAdd({
      table, noun, entries, name,
      add: async (nextName) => { await addExpenseType(await getDb(), category, nextName); },
      refresh: loadEntries,
    });
    entries = result.entries;
    note = result.note;
    if (result.added) newName = '';
  }
  async function rename(entry: CatalogEntry, name: string) {
    if (name.trim() === entry.name) return;
    const result = await runCatalogRename({
      table, noun, entries, id: entry.id, name,
      rename: async (entryId, nextName) => renameExpenseType(await getDb(), entryId, nextName),
      refresh: loadEntries,
    });
    entries = result.entries;
    note = result.note;
  }
  async function toggle(entry: CatalogEntry) {
    const result = await runCatalogToggle({
      table, noun, entries, entry,
      setActive: async (entryId, active) => setExpenseTypeActive(await getDb(), entryId, active),
      refresh: loadEntries,
    });
    entries = result.entries;
    note = result.note;
  }
  async function del(entry: CatalogEntry) {
    const result = await runCatalogDelete({
      table, noun, usedOn, entries, entry,
      remove: async (entryId) => deleteExpenseTypeIfUnused(await getDb(), entryId),
      setActive: async (entryId, active) => setExpenseTypeActive(await getDb(), entryId, active),
      refresh: loadEntries,
    });
    entries = result.entries;
    note = result.note;
  }
</script>

<section class="types {category}" aria-labelledby="expense-types-{category}">
  <h2 id="expense-types-{category}">{title}</h2>

  <div class="add">
    <input aria-label={`Add a type to ${title}`} placeholder={withoutExample(addLabel)} bind:value={newName} maxlength={EXPENSE_TYPE_NAME_MAX}
      onkeydown={(e) => e.key === 'Enter' && add()} />
    <BigButton onclick={add}>Add</BigButton>
  </div>

  <p class="note" class:visible={note !== ''} role="status" aria-live="polite">{note}</p>

  {#if loaded && entries.length === 0}
    <p class="empty">No types here yet. Add one above (e.g. {examples}).</p>
  {:else}
    <ul>
      {#each entries as e (e.id)}
        <li class:inactive={!e.active}>
          <input aria-label={`Rename ${noun} ${e.name}`} class="name" value={e.name} maxlength={EXPENSE_TYPE_NAME_MAX} use:fitToText={e.name} onmouseenter={showFullValueIfCut}
            onblur={(ev) => rename(e, (ev.currentTarget as HTMLInputElement).value)} />
          <span class="acts">
            <button aria-label={`${e.active ? 'Deactivate' : 'Activate'} ${noun} ${e.name}`}
              class="toggle" class:on={e.active} onclick={() => toggle(e)}>{e.active ? '● Active' : 'Inactive'}</button>
            <button aria-label={`Delete ${noun} ${e.name}`} class="del" onclick={() => del(e)}>Delete</button>
          </span>
        </li>
      {/each}
    </ul>
  {/if}
</section>

<style>
  /* Wide enough for a long name on one line; a name's box starts as wide as the name (see `fitToText`). */
  .types { max-width: min(100%, calc(820px * var(--fs-scale))); margin-bottom: var(--sp-8); }
  .add { max-width: calc(560px * var(--fs-scale)); }
  h2 { margin: 0 0 var(--sp-3); padding: var(--sp-2) var(--sp-4); border-radius: var(--r-sm); font-size: var(--fs-lg); font-weight: 600; }
  .vehicle h2 { background: var(--accent-tint); }
  .general h2 { background: var(--bg-sunken); }
  .add { display: flex; gap: var(--sp-3); margin-bottom: var(--sp-4); }
  .add input { flex: 1; min-width: 0; height: var(--input-h); padding: 0 14px; font-size: var(--fs-base); border: 1px solid var(--border); border-radius: var(--r-sm); background: var(--bg-surface); }
  .note { background: var(--amber-50); color: var(--amber-600); padding: var(--sp-3) var(--sp-4); border-radius: var(--r-sm); }
  .note:not(.visible) { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
  .empty { color: var(--text-secondary); }
  ul { list-style: none; margin: 0; padding: 0; }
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
