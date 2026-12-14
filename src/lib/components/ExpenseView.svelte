<script lang="ts">
  import { formatDollars } from '$lib/money';
  import { EXPENSE_CATEGORIES, EXPENSE_CATEGORY_LABELS } from '$lib/expense/category';
  import { expenseSnapshotSection, isSectionedExpenseSnapshot } from '$lib/expense/snapshot';
  import type { ExpenseSnapshot, LegacyExpenseItem } from '$lib/expense/types';

  let { snap }: { snap: ExpenseSnapshot } = $props();

  // Legacy snapshots (no snapshotVersion) keep their original flat layout.
  const sections = $derived.by(() => {
    if (!isSectionedExpenseSnapshot(snap)) return null;
    const sectioned = snap;
    return EXPENSE_CATEGORIES.map((category) => ({
      category,
      label: EXPENSE_CATEGORY_LABELS[category],
      ...expenseSnapshotSection(sectioned, category),
    }));
  });
</script>

{#snippet itemTable(items: LegacyExpenseItem[], emptyText: string)}
  <table>
    <thead><tr><th>Date</th><th>Description</th><th class="right">Amount</th></tr></thead>
    <tbody>
      {#each items as item}
        <tr>
          <td class="date tnum">{item.date}</td>
          <td class="what">{item.description}</td>
          <td class="right tnum">{formatDollars(item.amountCents)}</td>
        </tr>
      {:else}
        {#if emptyText}<tr><td class="empty" colspan="3">{emptyText}</td></tr>{/if}
      {/each}
    </tbody>
  </table>
{/snippet}

<article class="sheet">
  <header class="top">
    <div>
      {#if snap.logoDataUrl}<img class="logo" src={snap.logoDataUrl} alt="" />{/if}
      <div class="title">EXPENSE REPORT</div>
    </div>
    <div class="meta">
      <div class="number">#{snap.reportNumber}</div>
      <div class="muted">Report date <span class="nw">{snap.reportDate}</span></div>
      <div class="muted">Period <span class="nw">{snap.periodStart}</span> - <span class="nw">{snap.periodEnd}</span></div>
    </div>
  </header>

  <div class="identity">
    <div class="label">Prepared by</div>
    <div class="strong">{snap.inspectorName}</div>
    <div>{snap.inspectorAddress}</div>
    <div>Inspector # {snap.inspectorNumber}</div>
  </div>

  {#if sections}
    {#each sections as section (section.category)}
      <h3>{section.label}</h3>
      {@render itemTable(section.items, `No ${section.label.toLowerCase()}`)}
    {/each}
    <div class="totals">
      {#each sections as section (section.category)}
        <div class="line">
          <span>{section.label} subtotal</span>
          <span class="tnum">{formatDollars(section.subtotalCents)}</span>
        </div>
      {/each}
      <div class="total">
        <span>TOTAL</span><span class="tnum">{formatDollars(snap.totalCents)}</span>
      </div>
    </div>
  {:else}
    {@render itemTable(snap.items, '')}

    <div class="total">
      <span>TOTAL</span><span class="tnum">{formatDollars(snap.totalCents)}</span>
    </div>
  {/if}
</article>

<style>
  /* width: a size container has no width of its own, and in the centred preview it would shrink to nothing. */
  .sheet { background: var(--bg-surface); border: 1px solid var(--border); border-radius: var(--r-lg);
    box-shadow: var(--shadow-card); padding: var(--sp-8); width: 100%; max-width: 820px; container-type: inline-size; font-size: var(--fs-base); }
  .top { display: flex; justify-content: space-between; align-items: flex-start; gap: var(--sp-4); }
  .logo { max-width: 200px; max-height: 72px; object-fit: contain; display: block; margin-bottom: var(--sp-2); }
  .title { font-size: var(--fs-2xl); font-weight: 800; color: var(--accent-strong); letter-spacing: 1px; }
  .meta { text-align: right; }
  .number { font-size: var(--fs-lg); font-weight: 700; }
  .muted { color: var(--text-secondary); font-size: var(--fs-sm); }
  .identity { margin: var(--sp-6) 0; }
  .label { font-size: var(--fs-xs); text-transform: uppercase; letter-spacing: .4px;
    color: var(--accent-strong); font-weight: 700; margin-bottom: var(--sp-1); }
  .strong { font-weight: 700; }
  h3 { font-size: var(--fs-lg); font-weight: 600; color: var(--accent-strong); margin: var(--sp-6) 0 var(--sp-2); }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; padding: var(--sp-3); border-bottom: 1px solid var(--border); vertical-align: top; }
  th { font-size: var(--fs-xs); text-transform: uppercase; letter-spacing: .4px; color: var(--text-secondary); }
  .date { width: 140px; white-space: nowrap; }
  .right { text-align: right; white-space: nowrap; }
  .empty { color: var(--text-muted); font-style: italic; }
  .totals { margin: var(--sp-6) 0 0 auto; max-width: 360px; display: flex; flex-direction: column; gap: var(--sp-1); }
  .totals .line { display: flex; justify-content: space-between; gap: var(--sp-4); padding: 0 var(--sp-4); color: var(--text-secondary); }
  .totals .total { margin: var(--sp-2) 0 0; max-width: none; }
  .total { margin: var(--sp-6) 0 0 auto; max-width: 360px; display: flex;
    justify-content: space-between; align-items: center; padding: var(--sp-3) var(--sp-4);
    background: var(--accent-fill); color: #fff; border-radius: var(--r-md);
    font-size: var(--fs-xl); font-weight: 700; }
  /* With too little room for three columns (em of the sheet's own text), the date and the amount
     share a line and the description takes the full width under them, instead of a ribbon a few
     words wide between two columns that cannot shrink. */
  @container (max-width: 30em) {
    table, tbody { display: block; }
    thead { display: none; }
    tr { display: grid; grid-template-columns: 1fr auto; gap: var(--sp-1) var(--sp-3); padding: var(--sp-3) 0; border-bottom: 1px solid var(--border); }
    td { padding: 0; border: 0; }
    .date { width: auto; font-weight: 600; }
    .what, .empty { grid-column: 1 / -1; grid-row: 2; }
    .empty { grid-row: 1; }
  }
  @media (max-width: 700px) {
    .sheet { padding: var(--sp-4); }
    .top { flex-direction: column; }
    .meta { text-align: left; }
    th, td { padding: var(--sp-2); }
    .date { width: auto; }
  }
</style>
