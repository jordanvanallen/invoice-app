<script lang="ts">
  import { beforeNavigate } from '$app/navigation';
  import { tick, untrack } from 'svelte';
  import DatePicker from './DatePicker.svelte';
  import { getDb } from '$lib/db';
  import {
    firstTrackedSeq,
    listEarlierInvoicesForYear,
    saveEarlierInvoices,
  } from '$lib/db/earlier-invoice-repo';
  import {
    earlierInvoiceLimit,
    earlierNumbersAreListed,
    formatInvoiceNumberList,
    missingEarlierNumbers,
    sumEarlierInvoices,
    type EarlierInvoice,
    type EarlierInvoiceProblem,
  } from '$lib/earlierInvoices';
  import { formatDollars } from '$lib/money';
  import { backupNow } from '$lib/stores/backup';
  import { loadSettings } from '$lib/stores/settings';
  import type { BasisPoints } from '$lib/types';
  import {
    canAddEarlierGridRow,
    earlierGridAmount,
    earlierGridEntries,
    earlierGridRowAmounts,
    earlierGridRows,
    nextEarlierGridRow,
    type EarlierGridRow,
  } from '$lib/ui/earlierInvoiceGrid';
  import { errorMessage } from '$lib/ui/errorMessage';
  import { bpToPercentInput } from '$lib/ui/format';

  interface Props {
    /** The year being edited. */
    year: number;
    /** Years offered in the year list, newest first. */
    yearOptions: number[];
    /** Invoice number whose amount field takes focus once the grid has loaded. */
    focusSeq?: number | null;
    onSaved: () => void | Promise<void>;
    onClose: () => void;
  }

  let { year = $bindable(), yearOptions, focusSeq = null, onSaved, onClose }: Props = $props();

  type LoadState = 'loading' | 'ready' | 'error';
  let loadState = $state<LoadState>('loading');
  let loadError = $state('');
  let loadedYear = $state<number | null>(null);
  let firstSeq = $state<number | null>(null);
  let saved = $state<EarlierInvoice[]>([]);
  let rows = $state<EarlierGridRow[]>([]);
  let loadedRowsJson = $state('[]');
  let taxRateBp = $state<BasisPoints>(0);
  let saving = $state(false);
  /** Where keyboard focus goes after a save, which replaces the grid and disables the Save button. */
  let cardHeading = $state<HTMLHeadingElement | null>(null);
  let attempted = $state(false);
  let saveError = $state('');
  /** The rows as they were when `saveError` was set; the message goes once they change. */
  let saveErrorRows = $state('');
  let savedNote = $state('');
  let leaveBlocked = $state(false);
  /** Recalculate every row's HST at the current rate on the next save. */
  let retax = $state(false);
  let card = $state<HTMLElement>();
  let loadRequest = 0;

  const savedBySeq = $derived(new Map(saved.map((invoice) => [invoice.seq, invoice])));
  const limit = $derived(earlierInvoiceLimit(firstSeq));
  /** Whether the grid lists every number before the first in-app invoice (false when there are too many). */
  const listed = $derived(earlierNumbersAreListed(firstSeq));
  const canAdd = $derived(canAddEarlierGridRow(firstSeq, rows));
  const dirty = $derived(loadState === 'ready' && (retax || JSON.stringify(rows) !== loadedRowsJson));
  /** Saved invoices whose HST was worked out at a rate other than the one Settings has now. */
  const staleRateCount = $derived(saved.filter((invoice) => invoice.taxRateBp !== taxRateBp).length);
  const checked = $derived(earlierGridEntries(year, rows, firstSeq));
  const amounts = $derived(rows.map(
    (row) => earlierGridRowAmounts(row, retax ? undefined : savedBySeq.get(row.seq), taxRateBp),
  ));
  const totals = $derived(sumEarlierInvoices(amounts.filter((entry) => entry !== null)));
  const missing = $derived(missingEarlierNumbers(firstSeq, checked.entries.map((entry) => entry.seq)));
  const taxLabel = $derived(taxRateBp > 0 ? `HST ${bpToPercentInput(taxRateBp)}%` : 'HST (not charged)');
  const problemsBySeq = $derived.by(() => {
    const bySeq = new Map<number, EarlierInvoiceProblem[]>();
    for (const problem of checked.problems) {
      bySeq.set(problem.seq, [...(bySeq.get(problem.seq) ?? []), problem]);
    }
    return bySeq;
  });

  /** Messages a row shows: a mistyped amount at once, everything else after a save attempt. */
  function rowMessages(row: EarlierGridRow): string[] {
    const problems = problemsBySeq.get(row.seq) ?? [];
    const shown = attempted ? problems : problems.filter(() => earlierGridAmount(row.amountText) === 'invalid');
    return [...new Set(shown.map((problem) => problem.message))];
  }

  async function load(target: number, focus: number | null): Promise<void> {
    const requestId = ++loadRequest;
    loadState = 'loading';
    loadError = '';
    saveError = '';
    savedNote = '';
    attempted = false;
    leaveBlocked = false;
    retax = false;
    try {
      const [db, settings] = await Promise.all([getDb(), loadSettings()]);
      const [nextFirst, nextSaved] = await Promise.all([
        firstTrackedSeq(db, target),
        listEarlierInvoicesForYear(db, target),
      ]);
      if (requestId !== loadRequest) return;
      firstSeq = nextFirst;
      saved = nextSaved;
      taxRateBp = settings.registered ? settings.taxRateBp : 0;
      rows = earlierGridRows(nextFirst, nextSaved);
      loadedRowsJson = JSON.stringify(rows);
      loadedYear = target;
      loadState = 'ready';
      if (focus !== null) {
        await tick();
        document.getElementById(`earlier-amount-${focus}`)?.focus();
      }
    } catch (error) {
      if (requestId !== loadRequest) return;
      loadError = errorMessage(error);
      loadState = 'error';
    }
  }

  let handledFocus: number | null = null;

  // Load when the year changes; move focus when a different row is asked for.
  $effect(() => {
    const target = year;
    const focus = focusSeq;
    if (target !== loadedYear) {
      // Typed amounts are only kept by Save, so an outside year change must not drop them.
      if (loadedYear !== null && untrack(() => dirty)) {
        year = loadedYear;
        leaveBlocked = true;
        // The row asked for belongs to the other year, so it must not take focus here.
        handledFocus = focus;
        return;
      }
      handledFocus = focus;
      void load(target, focus);
    } else if (focus !== null && focus !== handledFocus) {
      handledFocus = focus;
      document.getElementById(`earlier-amount-${focus}`)?.focus();
    }
  });

  function chooseYear(event: Event): void {
    year = Number((event.currentTarget as HTMLSelectElement).value);
  }

  function normalizeAmount(row: EarlierGridRow): void {
    const cents = earlierGridAmount(row.amountText);
    if (typeof cents === 'number') row.amountText = (cents / 100).toFixed(2);
  }

  function addRow(): void {
    const row = nextEarlierGridRow(rows);
    rows = [...rows, row];
    void tick().then(() => document.getElementById(`earlier-amount-${row.seq}`)?.focus());
  }

  function discard(): void {
    rows = JSON.parse(loadedRowsJson) as EarlierGridRow[];
    retax = false;
    attempted = false;
    saveError = '';
    leaveBlocked = false;
  }

  async function save(): Promise<void> {
    if (saving || loadState !== 'ready') return;
    attempted = true;
    saveError = '';
    savedNote = '';
    if (checked.problems.length > 0) return; // shown from `checked`, so it clears as the rows are fixed
    saving = true;
    try {
      const result = await saveEarlierInvoices(await getDb(), year, checked.entries, taxRateBp, { retaxAll: retax });
      const count = result.length;
      await load(year, null);
      savedNote = `Saved ${count} earlier ${count === 1 ? 'invoice' : 'invoices'} for ${year}.`;
      // The reload replaced the grid and disabled the Save button that had focus.
      await tick();
      cardHeading?.focus();
      void backupNow();
      await onSaved();
    } catch (error) {
      saveError = `Couldn't save: ${errorMessage(error)}`;
      saveErrorRows = JSON.stringify(rows);
    } finally {
      saving = false;
    }
  }

  function close(): void {
    if (dirty) {
      leaveBlocked = true;
      return;
    }
    onClose();
  }

  // Typed amounts are saved only by the Save button, so don't let a page change drop them silently.
  beforeNavigate((navigation) => {
    if (!dirty || navigation.willUnload) return;
    navigation.cancel();
    leaveBlocked = true;
    card?.scrollIntoView({ block: 'nearest' });
  });
</script>

<section class="earlier" aria-labelledby="earlier-invoices-title" bind:this={card}>
  <header>
    <h2 id="earlier-invoices-title" tabindex="-1" bind:this={cardHeading}>Earlier invoices for {year}</h2>
    <label class="year">
      <span>Year</span>
      <select value={String(year)} disabled={dirty || saving} onchange={chooseYear}
        title={dirty ? 'Save or discard your changes to switch year' : undefined}>
        {#each yearOptions as option (option)}<option value={String(option)}>{option}</option>{/each}
      </select>
    </label>
    {#if loadState === 'ready' && listed && limit !== null && limit > 0}
      <span class="meta">{totals.count} of {limit} entered</span>
    {/if}
    <button type="button" class="plain" onclick={close}>Close</button>
  </header>

  <!-- For screen readers: said when a save has finished. Always on the page, and outside the part
       below that is taken away while the list reloads: a screen reader announces what is put into
       a status region, not a region that arrives already full. -->
  <p class="said" role="status">{savedNote && !dirty ? savedNote : ''}</p>

  {#if loadState === 'loading'}
    <p class="body" role="status">Loading earlier invoices…</p>
  {:else if loadState === 'error'}
    <div class="body">
      <p class="error" role="alert">Could not load earlier invoices: {loadError}</p>
      <button type="button" class="plain" onclick={() => load(year, null)}>Retry</button>
    </div>
  {:else if limit === 0 && rows.length === 0}
    <p class="body">
      Your first {year} invoice made in this app is <b>#1</b>, so there are no earlier invoices to add for {year}.
    </p>
  {:else}
    <div class="body">
      <p class="hint">
        {#if limit === null}
          No {year} invoice has been locked in this app yet. Enter the invoices you made before using it,
          starting at #1. Invoices you make in the app will be numbered after them.
        {:else if !listed}
          Your first {year} invoice made in this app is <b>#{firstSeq}</b>. Enter the invoices you made
          before it, adding a row for each one.
        {:else}
          Your first {year} invoice made in this app is <b>#{firstSeq}</b>, so the invoices before it are
          <b>#1{limit > 1 ? ` to #${limit}` : ''}</b>.
        {/if}
        Type each one's amount before tax. The HST and total are worked out for you. An invoice entered
        here is recorded as totals only, so year-end figures are complete.
      </p>
      {#if retax}
        <p class="rate-note" role="status">
          HST is now worked out at the rate in your Settings for every row below. Save to keep it.
        </p>
      {:else if staleRateCount > 0}
        <p class="rate-note">
          <span>
            {staleRateCount} {staleRateCount === 1 ? 'invoice was' : 'invoices were'} saved when your Settings
            had a different HST rate, and {staleRateCount === 1 ? 'keeps' : 'keep'} the HST worked out then.
          </span>
          <button type="button" class="plain" disabled={saving} onclick={() => (retax = true)}>Recalculate HST for every row</button>
        </p>
      {/if}
      <!-- Groups, not ARIA table roles: with the date picker's modal dialog inside a table cell,
           the Mac webview exposed nothing of the open calendar to assistive technology. The
           column headings are for the eye only, since every control and figure names itself. -->
      <!-- Locked while a save is running: the grid is reloaded from what was saved, which would
           silently drop anything typed in the meantime. -->
      <fieldset class="grid" aria-label={`Earlier invoices for ${year}`} disabled={saving}>
        <div class="line head" aria-hidden="true">
          <span>Invoice #</span>
          <span>Date (optional)</span>
          <span>Amount before tax</span>
          <span class="right">{taxLabel}</span>
          <span class="right">Total</span>
        </div>
        {#each rows as row, index (row.seq)}
          {@const amount = amounts[index]}
          {@const messages = rowMessages(row)}
          <div class="line" role="group" aria-label={`Invoice ${row.seq}-${year}`}>
            <span class="number" aria-hidden="true">#{row.seq}-{year}</span>
            <span class="date">
              <span class="mobile-label">Date (optional)</span>
              <DatePicker bind:value={row.issueDate} ariaLabel={`Date of invoice ${row.seq} (optional)`} block />
              {#if row.issueDate}
                <button type="button" class="clear" title="Clear this date"
                  aria-label={`Clear the date of invoice ${row.seq}`} onclick={() => (row.issueDate = '')}>✕</button>
              {/if}
            </span>
            <span class="amount">
              <span class="mobile-label">Amount before tax</span>
              <span class="money" class:bad={earlierGridAmount(row.amountText) === 'invalid'}>
                <span>$</span>
                <input id={`earlier-amount-${row.seq}`} class="tnum" inputmode="decimal" placeholder="0.00"
                  aria-label={`Amount before tax for invoice ${row.seq}`}
                  bind:value={row.amountText} onblur={() => normalizeAmount(row)} />
              </span>
            </span>
            <span class="calc tnum">
              <span class="mobile-label spoken">{taxLabel}</span>{amount ? formatDollars(amount.taxCents) : '—'}
            </span>
            <span class="calc total tnum">
              <span class="mobile-label spoken">Total</span>{amount ? formatDollars(amount.totalCents) : '—'}
            </span>
            {#if messages.length}
              <div class="warns">{#each messages as message}<span>⚠ {message}</span>{/each}</div>
            {/if}
          </div>
        {/each}
        <div class="line foot" role="group" aria-label="Totals">
          <span class="foot-label">
            {totals.count} earlier {totals.count === 1 ? 'invoice' : 'invoices'}
          </span>
          <span class="right tnum"><span class="mobile-label spoken">Before tax</span>{formatDollars(totals.subtotalCents)}</span>
          <span class="right tnum"><span class="mobile-label spoken">HST</span>{formatDollars(totals.taxCents)}</span>
          <span class="right tnum"><span class="mobile-label spoken">Total</span>{formatDollars(totals.totalCents)}</span>
        </div>
      </fieldset>
      {#if canAdd}
        <button type="button" class="add" disabled={saving} onclick={addRow}>+ Add another invoice number</button>
      {/if}
    </div>

    <footer>
      <div class="status">
        {#if leaveBlocked && dirty}
          <p class="error" role="alert">You have unsaved earlier invoices. Save them or discard the changes first.</p>
        {/if}
        {#if attempted && checked.problems.length > 0}
          <p class="error" role="alert">{checked.problems[0].message}</p>
        {:else if saveError && JSON.stringify(rows) === saveErrorRows}
          <p class="error" role="alert">{saveError}</p>
        {/if}
        <!-- (Shown here; said by the status region at the top of the card.) -->
        {#if savedNote && !dirty}<p class="ok">{savedNote}</p>{/if}
        {#if missing.length > 0}
          <p class="muted">Still to enter: {formatInvoiceNumberList(missing)}</p>
        {:else if listed && limit !== null && limit > 0}
          <p class="muted">Every invoice before #{firstSeq} has an amount.</p>
        {/if}
      </div>
      <div class="actions">
        {#if dirty}<button type="button" class="plain" disabled={saving} onclick={discard}>Discard changes</button>{/if}
        <button type="button" class="primary" disabled={!dirty || saving} onclick={save}>
          {saving ? 'Saving…' : 'Save earlier invoices'}
        </button>
      </div>
    </footer>
  {/if}
</section>

<style>
  h2:focus { outline: none; }
  .said { position: absolute; width: 1px; height: 1px; margin: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .earlier { container-type: inline-size; margin: 0 0 var(--sp-6); background: var(--bg-surface); border: 1px solid var(--border); border-radius: var(--r-lg); box-shadow: var(--shadow-card); }
  header { display: flex; align-items: center; gap: var(--sp-3) var(--sp-4); flex-wrap: wrap; padding: var(--sp-3) var(--sp-4); background: var(--accent-tint); border-bottom: 1px solid var(--border); border-radius: var(--r-lg) var(--r-lg) 0 0; }
  h2 { margin: 0 auto 0 0; font-size: var(--fs-lg); font-weight: 600; }
  .year { display: flex; align-items: center; gap: var(--sp-2); color: var(--text-secondary); font-size: var(--fs-sm); font-weight: 600; }
  select { min-height: 44px; padding: 0 var(--sp-3); border: 1px solid var(--border-strong); border-radius: var(--r-sm); background: var(--bg-surface); }
  select:disabled { opacity: .6; }
  .meta { color: var(--text-secondary); font-size: var(--fs-sm); font-weight: 600; }
  .body { margin: 0; padding: var(--sp-4); }
  .hint { margin: 0 0 var(--sp-4); padding: var(--sp-3) var(--sp-4); background: var(--accent-tint); color: var(--text-secondary); border-radius: var(--r-md); font-size: var(--fs-sm); }
  .hint b { color: var(--text-primary); }
  fieldset.grid { min-width: 0; margin: 0; padding: 0; border: 0; }
  .line { display: grid; grid-template-columns: 9ch calc(240px * var(--fs-scale)) minmax(130px, 200px) minmax(9ch, 1fr) minmax(10ch, 1fr); align-items: center; gap: var(--sp-3); padding: var(--sp-2) 0; border-top: 1px solid var(--border); }
  .line.head { border-top: 0; padding-top: 0; color: var(--text-secondary); font-size: var(--fs-sm); font-weight: 700; }
  .right, .calc { text-align: right; white-space: nowrap; }
  .number { color: var(--accent-strong); font-weight: 700; white-space: nowrap; }
  .date { display: flex; align-items: center; gap: var(--sp-2); min-width: 0; }
  .date :global(.dp) { flex: 1; min-width: 0; }
  .clear { flex: none; width: 44px; height: var(--input-h); border: 1px solid var(--border); border-radius: var(--r-sm); background: var(--bg-surface); color: var(--text-muted); cursor: pointer; }
  .clear:hover { color: var(--red-600); border-color: var(--red-600); }
  .amount { display: block; }
  .money { display: flex; align-items: center; min-height: var(--input-h); padding-left: var(--sp-3); border: 1px solid var(--border-strong); border-radius: var(--r-sm); background: var(--bg-surface); color: var(--text-secondary); }
  .money:focus-within { outline: 3px solid var(--accent); outline-offset: 2px; }
  .money.bad { border-color: var(--red-600); }
  .money input { width: 100%; min-width: 0; min-height: calc(var(--input-h) - 2px); padding: 0 var(--sp-3) 0 var(--sp-2); border: 0; outline: 0; background: transparent; text-align: right; }
  .calc { color: var(--text-secondary); }
  .calc.total { color: var(--text-primary); font-weight: 700; }
  .warns { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: var(--sp-3); }
  .warns span { color: var(--amber-600); font-size: var(--fs-sm); }
  /* Same columns as the rows above, so each total sits under its own column. */
  .line.foot { border-top: 2px solid var(--border-strong); padding-top: var(--sp-3); font-weight: 700; }
  .foot-label { grid-column: 1 / 3; }
  .rate-note { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-2) var(--sp-4); flex-wrap: wrap; margin: 0 0 var(--sp-4); padding: var(--sp-3) var(--sp-4); background: var(--amber-50); border-radius: var(--r-md); font-size: var(--fs-sm); }
  .mobile-label { display: none; }
  /* Hidden from the eye in the wide layout, where the column heading does the job, but still read out. */
  .mobile-label.spoken { display: block; position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .add { width: 100%; min-height: 48px; margin-top: var(--sp-2); border: 1px dashed var(--border-strong); border-radius: var(--r-sm); background: var(--bg-surface); color: var(--accent-strong); font-size: var(--fs-base); font-weight: 600; cursor: pointer; }
  .add:hover { background: var(--accent-tint); }
  footer { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3) var(--sp-4); flex-wrap: wrap; padding: var(--sp-3) var(--sp-4); border-top: 1px solid var(--border); }
  .status p { margin: 0; font-size: var(--fs-sm); }
  .muted { color: var(--text-secondary); }
  .error { color: var(--red-600); font-weight: 600; }
  .ok { color: var(--green-600); font-weight: 600; }
  .actions { display: flex; gap: var(--sp-2); flex-wrap: wrap; margin-left: auto; }
  button.plain, button.primary { min-height: var(--target); padding: 0 var(--sp-4); border: 1px solid var(--border-strong); border-radius: var(--r-sm); background: var(--bg-surface); color: var(--accent-strong); font-size: var(--fs-sm); font-weight: 600; cursor: pointer; }
  button.plain:hover:not(:disabled) { background: var(--accent-tint); }
  button.primary { color: #fff; background: var(--accent-fill); border-color: var(--accent-fill); }
  button.primary:hover:not(:disabled) { background: var(--accent-fill-hover); }
  button:disabled { opacity: .55; cursor: default; }
  /* In em so the switch to stacked rows moves with the Text size setting (42em is 756px at normal size). */
  @container (max-width: 42em) {
    .line.head { display: none; }
    .line, .line.foot { grid-template-columns: 1fr 1fr; }
    .number, .date, .amount, .foot-label { grid-column: 1 / -1; }
    .mobile-label, .mobile-label.spoken { display: block; position: static; width: auto; height: auto; overflow: visible; clip-path: none; white-space: normal; color: var(--text-secondary); font-size: var(--fs-sm); font-weight: 600; }
    .calc, .right { text-align: left; }
  }
</style>
