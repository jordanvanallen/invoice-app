<script lang="ts">
  import { onMount } from 'svelte';
  import { getDb } from '$lib/db';
  import { expenseSummaryForRange } from '$lib/db/expense-repo';
  import { assignExpenseItemType, listExpenseTypes } from '$lib/db/expense-type-repo';
  import { EXPENSE_CATEGORIES, EXPENSE_CATEGORY_LABELS } from '$lib/expense/category';
  import type { ExpenseSummaryItemRow, ExpenseType } from '$lib/expense/types';
  import { formatDollars } from '$lib/money';
  import { errorMessage } from '$lib/ui/errorMessage';
  import { formatIsoDate } from '$lib/validation';
  import '$lib/styles/history.css';

  type LoadState = 'loading' | 'ready' | 'error';

  let loadState = $state<LoadState>('loading');
  let loadError = $state('');
  let items = $state<ExpenseSummaryItemRow[]>([]);
  let types = $state<ExpenseType[]>([]);
  let showAll = $state(false);
  /** Rows changed on this visit stay listed, so a row never vanishes under the pointer. */
  let touched = $state<number[]>([]);
  let savingItem = $state<number | null>(null);
  let actionError = $state('');

  const untypedCount = $derived(items.filter((item) => item.typeId === null).length);
  const visible = $derived(showAll
    ? items
    : items.filter((item) => item.typeId === null || touched.includes(item.itemId)));

  async function load(): Promise<void> {
    const db = await getDb();
    const [summary, nextTypes] = await Promise.all([expenseSummaryForRange(db, null), listExpenseTypes(db)]);
    items = summary.items;
    types = nextTypes;
  }

  async function loadPage(): Promise<void> {
    loadState = 'loading';
    loadError = '';
    try {
      await load();
      loadState = 'ready';
    } catch (error) {
      loadError = errorMessage(error);
      loadState = 'error';
    }
  }

  onMount(() => { void loadPage(); });

  /** Types a row may take: its own section when the report froze sections, otherwise any. */
  function choices(item: ExpenseSummaryItemRow, category: ExpenseType['category']): ExpenseType[] {
    if (item.sectionLocked && item.category !== category) return [];
    return types.filter((type) => type.category === category && (type.active || type.id === item.typeId));
  }

  async function assign(item: ExpenseSummaryItemRow, event: Event): Promise<void> {
    const select = event.currentTarget as HTMLSelectElement;
    const typeId = select.value === '' ? null : Number(select.value);
    savingItem = item.itemId;
    actionError = '';
    if (!touched.includes(item.itemId)) touched = [...touched, item.itemId];
    try {
      await assignExpenseItemType(await getDb(), item.itemId, typeId);
    } catch (error) {
      actionError = `Couldn't save the type for “${item.description}”: ${errorMessage(error)}`;
      // Show what is actually saved, not the choice that was refused.
      select.value = item.typeId === null ? '' : String(item.typeId);
    }
    try {
      await load();
    } catch (error) {
      actionError = `Couldn't refresh the list: ${errorMessage(error)}`;
    } finally {
      savingItem = null;
    }
  }
</script>

<div class="history-head">
  <div>
    <h1>Give Expenses a Type</h1>
    <p>
      For expenses on reports that are already locked. Choosing a type only changes how summaries
      group them. A locked report itself, and its printout, never changes.
    </p>
  </div>
  <a class="back" href="/expense-types">Edit the type list</a>
</div>

{#if actionError}<p class="history-error" role="alert">{actionError}</p>{/if}

{#if loadState === 'loading'}
  <p class="history-status" role="status">Loading expenses…</p>
{:else if loadState === 'error'}
  <div class="history-empty">
    <p class="history-error" role="alert">Could not load expenses: {loadError}</p>
    <button class="history-export" onclick={loadPage}>Retry</button>
  </div>
{:else if items.length === 0}
  <p class="history-status">No locked expense reports yet. New expenses get their type on the expense report itself.</p>
{:else}
  <div class="toolbar">
    <p class="summary" role="status">
      {#if untypedCount === 0}
        Every expense on a locked report has a type.
      {:else}
        <b>{untypedCount}</b> of {items.length} {items.length === 1 ? 'expense' : 'expenses'}
        {untypedCount === 1 ? 'has' : 'have'} no type yet.
      {/if}
    </p>
    <div class="history-presets" role="group" aria-label="Which expenses to list">
      <button type="button" aria-pressed={!showAll} onclick={() => (showAll = false)}>No type yet</button>
      <button type="button" aria-pressed={showAll} onclick={() => (showAll = true)}>All expenses</button>
    </div>
  </div>

  {#if visible.length === 0}
    <p class="history-status">Nothing left to sort. Choose “All expenses” to change a type.</p>
  {:else}
    <ul class="rows">
      {#each visible as item (item.itemId)}
        <li>
          <div class="what">
            <span class="description">{item.description || 'No description'}</span>
            <span class="meta">
              {item.itemDate ? formatIsoDate(item.itemDate) : 'No date'} · report #{item.reportNumber} ·
              {item.section ? EXPENSE_CATEGORY_LABELS[item.section] : 'Older report, section not set'}
            </span>
          </div>
          <span class="amount tnum">{formatDollars(item.amountCents)}</span>
          <select
            aria-label={`Type for ${item.description || 'this expense'}, report ${item.reportNumber}`}
            class:empty={item.typeId === null}
            value={item.typeId === null ? '' : String(item.typeId)}
            disabled={savingItem !== null}
            onchange={(event) => assign(item, event)}
          >
            <option value="">No type</option>
            {#each EXPENSE_CATEGORIES as category (category)}
              {@const options = choices(item, category)}
              {#if options.length > 0}
                <optgroup label={EXPENSE_CATEGORY_LABELS[category]}>
                  {#each options as type (type.id)}
                    <option value={String(type.id)}>{type.name}</option>
                  {/each}
                </optgroup>
              {/if}
            {/each}
          </select>
        </li>
      {/each}
    </ul>
  {/if}
{/if}

<style>
  .back { align-self: center; color: var(--accent-strong); font-weight: 600; }
  .history-head p { max-width: calc(680px * var(--fs-scale)); }
  .toolbar { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3); flex-wrap: wrap; margin-bottom: var(--sp-4); }
  .summary { margin: 0; color: var(--text-secondary); }
  .summary b { color: var(--text-primary); }
  .rows { container-type: inline-size; list-style: none; margin: 0; padding: 0; }
  li { display: grid; grid-template-columns: minmax(0, 1fr) 11ch minmax(200px, 300px); align-items: center; gap: var(--sp-4); min-height: 64px; padding: var(--sp-2) var(--sp-4); border-bottom: 1px solid var(--border); }
  .what { display: flex; flex-direction: column; min-width: 0; }
  .description { font-weight: 600; overflow-wrap: anywhere; }
  .meta { color: var(--text-secondary); font-size: var(--fs-sm); }
  .amount { text-align: right; white-space: nowrap; font-weight: 700; }
  select { width: 100%; min-height: var(--target); padding: 0 var(--sp-3); border: 1px solid var(--border-strong); border-radius: var(--r-sm); background: var(--bg-surface); }
  select.empty { border-color: var(--amber-600); border-left-width: 3px; }
  select:disabled { opacity: .6; }
  @container (max-width: 720px) {
    li { grid-template-columns: minmax(0, 1fr) auto; }
    select { grid-column: 1 / -1; }
  }
</style>
