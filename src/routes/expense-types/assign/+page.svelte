<script lang="ts">
  import { onMount } from 'svelte';
  import { getDb } from '$lib/db';
  import { expenseSummaryForRange } from '$lib/db/expense-repo';
  import { assignExpenseItemType, assignExpenseItemTypes, listExpenseTypes } from '$lib/db/expense-type-repo';
  import { EXPENSE_CATEGORIES, EXPENSE_CATEGORY_LABELS } from '$lib/expense/category';
  import { expenseTypeSuggester } from '$lib/expense/suggestType';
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
  /** While the suggested types are being saved, all at once. */
  let savingSuggested = $state(false);
  let actionError = $state('');
  let doneNote = $state('');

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

  /** Reads descriptions against the types in use. Built again only when the type list changes. */
  const suggest = $derived(expenseTypeSuggester(types.filter((type) => type.active)));

  /**
   * For each expense with no type yet, the type its description names ("Fuel", "4 winter tires"),
   * among the types it may take (see `choices`). Nothing where the description names none, or
   * could mean two.
   */
  const suggestions = $derived(new Map(items.flatMap((item) => {
    if (item.typeId !== null) return [];
    const type = suggest(item.description, (candidate) => !item.sectionLocked || candidate.category === item.category);
    return type ? [[item.itemId, type] as const] : [];
  })));

  async function useSuggestions(): Promise<void> {
    if (suggestions.size === 0 || savingSuggested || savingItem !== null) return;
    const chosen = Array.from(suggestions, ([itemId, type]) => ({ itemId, typeId: type.id }));
    savingSuggested = true;
    actionError = '';
    doneNote = '';
    // They stay listed, each with its new type, so that any of them can be looked over and changed.
    touched = [...new Set([...touched, ...chosen.map((choice) => choice.itemId)])];
    let saved = false;
    try {
      const count = await assignExpenseItemTypes(await getDb(), chosen);
      saved = true;
      doneNote = count === 0
        ? 'Nothing was changed: those expenses already have a type, or their suggested types are no longer in use.'
        : `${count} ${count === 1 ? 'expense was' : 'expenses were'} given a type. Look over the types below and change any that is not right.`;
    } catch (error) {
      actionError = `Couldn't save the suggested types: ${errorMessage(error)}`;
    }
    try {
      await load();
    } catch (error) {
      // The list on screen is from before the change: take it away rather than leave menus that no
      // longer show what is saved. What was saved is said above; Retry reads the list again.
      loadError = errorMessage(error);
      loadState = 'error';
    } finally {
      savingSuggested = false;
    }
  }

  async function assign(item: ExpenseSummaryItemRow, event: Event): Promise<void> {
    const select = event.currentTarget as HTMLSelectElement;
    const typeId = select.value === '' ? null : Number(select.value);
    savingItem = item.itemId;
    actionError = '';
    doneNote = '';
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
      // As after the suggested types: not a list that no longer shows what is saved.
      loadError = errorMessage(error);
      loadState = 'error';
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
<!-- Always on the page, so that what is put into it is read out. -->
<p class="done" role="status">{doneNote}</p>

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

  {#if suggestions.size > 0}
    <div class="suggested-bar">
      <p>
        <b>{suggestions.size}</b> of them {suggestions.size === 1 ? 'names' : 'name'} a type in
        {suggestions.size === 1 ? 'its' : 'their'} description. Each is marked “Suggested” below.
      </p>
      <button type="button" class="use" disabled={savingSuggested || savingItem !== null} onclick={useSuggestions}>
        {savingSuggested
          ? 'Saving…'
          : suggestions.size === 1 ? 'Use the suggested type' : `Use the ${suggestions.size} suggested types`}
      </button>
    </div>
  {/if}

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
            {#if suggestions.has(item.itemId)}
              <span class="suggested">Suggested: {suggestions.get(item.itemId)?.name}</span>
            {/if}
          </div>
          <span class="amount tnum">{formatDollars(item.amountCents)}</span>
          <select
            aria-label={`Type for ${item.description || 'this expense'}, report ${item.reportNumber}`}
            class:empty={item.typeId === null}
            value={item.typeId === null ? '' : String(item.typeId)}
            disabled={savingItem !== null || savingSuggested}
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
  .suggested { color: var(--accent-strong); font-size: var(--fs-sm); font-weight: 600; overflow-wrap: anywhere; }
  .done { margin: 0; color: var(--text-primary); font-weight: 600; }
  .done:not(:empty) { margin-bottom: var(--sp-4); }
  .suggested-bar { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3) var(--sp-4); flex-wrap: wrap; margin-bottom: var(--sp-4); padding: var(--sp-3) var(--sp-4); border: 1px solid var(--border); border-radius: var(--r-md); background: var(--bg-surface); }
  .suggested-bar p { margin: 0; min-width: 0; flex: 1 1 280px; }
  .use { min-height: var(--target); padding: 0 var(--sp-4); border: 0; border-radius: var(--r-sm); background: var(--accent-fill); color: var(--on-accent); font-weight: 700; cursor: pointer; }
  .use:hover:not(:disabled) { background: var(--accent-fill-hover); }
  .use:disabled { opacity: .6; cursor: default; }
  .amount { text-align: right; white-space: nowrap; font-weight: 700; }
  select { width: 100%; min-height: var(--target); padding: 0 var(--sp-3); border: 1px solid var(--border-strong); border-radius: var(--r-sm); background: var(--bg-surface); }
  select.empty { border-color: var(--amber-600); border-left-width: 3px; }
  select:disabled { opacity: .6; }
  @container (max-width: 720px) {
    li { grid-template-columns: minmax(0, 1fr) auto; }
    select { grid-column: 1 / -1; }
  }
</style>
