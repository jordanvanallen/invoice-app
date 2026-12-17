<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte';
  import { goto } from '$app/navigation';
  import BigButton from '$lib/components/BigButton.svelte';
  import HistoryRangeControls from '$lib/components/HistoryRangeControls.svelte';
  import ReportPaper from '$lib/components/ReportPaper.svelte';
  import { getDb } from '$lib/db';
  import {
    duplicateExpenseReport,
    expenseSummaryForRange,
    listFinalizedExpenses,
    listVoidedExpenses,
    reprintExpenseSnapshot,
    restoreExpenseReport,
    searchExpenses,
  } from '$lib/db/expense-repo';
  import { NOTHING_UNLOCKED, unlockedWorkForNote } from '$lib/db/unlocked-repo';
  import { buildExpenseBreakdown, type ExpenseBreakdownLevel } from '$lib/expense/breakdown';
  import type { ExpenseListItem, ExpenseSummaryData } from '$lib/expense/types';
  import {
    calendarYearRange,
    createHistorySearchLifecycle,
    createLatestRequestGate,
    filterHistoryRows,
    groupHistoryRows,
    historyRangeLabel,
    partitionHistoryRows,
    resolveHistoryRange,
    sumExpenseHistory,
    type ClosedDateRange,
  } from '$lib/history/history';
  import { formatDollars } from '$lib/money';
  import { unlockedExpensesText } from '$lib/unlocked';
  import { expenseSummaryReport } from '$lib/pdf/expenseSummaryDoc';
  import { saveExpensePdf, saveExpenseSummaryPdf } from '$lib/pdf/generate';
  import { loadSettings } from '$lib/stores/settings';
  import { dismissRoutineToast, showSaveToast } from '$lib/stores/toast';
  import { defaultInvoicePeriod, toIsoDate } from '$lib/ui/date';
  import { errorMessage } from '$lib/ui/errorMessage';
  import { clearPrintRoot } from '$lib/ui/printReport';
  import { PDF_REPEAT_GUARD_MS, openingAsPdfNote, printButtonLabel, printReport, type PrintedAs } from '$lib/ui/printReportDoc';
  import { isPrintShortcut } from '$lib/ui/printShortcut';
  import { formatIsoDate } from '$lib/validation';
  import '$lib/styles/history.css';

  type LoadState = 'loading' | 'ready' | 'error';
  type SearchState = 'idle' | 'loading' | 'ready' | 'error';

  let loadState = $state<LoadState>('loading');
  let loadError = $state('');
  let finalized = $state<ExpenseListItem[]>([]);
  let cancelled = $state<ExpenseListItem[]>([]);
  let query = $state('');
  let searchRows = $state<ExpenseListItem[]>([]);
  let searchState = $state<SearchState>('idle');
  let searchError = $state('');
  let searchInput = $state<HTMLInputElement>();
  let openYears = $state<Record<number, boolean>>({});
  let cancelledOpen = $state(false);
  let cancelledToggle = $state<HTMLButtonElement>();
  let rangeStart = $state('');
  let rangeEnd = $state('');
  let busyAction = $state('');
  let actionError = $state('');
  // Breakdown of the selected range: Vehicle vs General/Admin, then by type.
  const LEVELS: ReadonlyArray<{ key: ExpenseBreakdownLevel; label: string }> = [
    { key: 'sections', label: 'Sections' },
    { key: 'types', label: 'Types' },
    { key: 'items', label: 'Every expense' },
  ];
  let level = $state<ExpenseBreakdownLevel>('types');
  let rangeSummary = $state<ExpenseSummaryData | null>(null);
  /** Which selection `rangeSummary` was read for (see `summaryKey`). */
  let rangeSummaryKey = $state('');
  /** The heading for the range `rangeSummary` was read for, so figures are never shown under another range's name. */
  let rangeSummaryLabel = $state('');
  let summaryError = $state('');
  let summaryRevision = $state(0);
  let businessName = $state('My business');
  let summaryPaper = $state<HTMLElement>();
  let printing = $state(false);
  /** Where the printout is going, when it opens in the PDF viewer rather than in a print window. */
  let printNote = $state('');
  const summaryRequests = createLatestRequestGate();
  const currentYear = new Date().getFullYear();
  const searchLifecycle = createHistorySearchLifecycle<ExpenseListItem>((snapshot) => {
    searchRows = snapshot.rows;
    searchState = snapshot.status;
    searchError = snapshot.error;
  });

  const searching = $derived(query.trim().length > 0);
  const resolution = $derived(resolveHistoryRange(rangeStart, rangeEnd));
  const rangedFinalized = $derived(filterHistoryRows(
    finalized,
    (report) => report.reportDate,
    resolution.range,
  ));
  const rangedCancelled = $derived(filterHistoryRows(
    cancelled,
    (report) => report.reportDate,
    resolution.range,
  ));
  const grouped = $derived(groupHistoryRows(rangedFinalized, (report) => report.reportDate).map((group) => ({
    year: group.year,
    reports: group.rows,
    rollup: sumExpenseHistory(group.rows),
  })));
  const currentYearRollup = $derived(sumExpenseHistory(
    rangedFinalized.filter((report) => report.reportDate.startsWith(`${currentYear}-`)),
  ));
  const rangedSearchRows = $derived(filterHistoryRows(
    searchRows,
    (report) => report.reportDate,
    resolution.range,
  ));
  const searchParts = $derived(partitionHistoryRows(rangedSearchRows));
  const visibleCancelled = $derived(searching ? searchParts.void : rangedCancelled);
  /** Expenses typed into a report that is not locked yet: not listed here, so the page says where they are. */
  let unlocked = $state(NOTHING_UNLOCKED);
  const hasSourceRecords = $derived(finalized.length > 0 || cancelled.length > 0);
  const breakdown = $derived(rangeSummary
    ? buildExpenseBreakdown(rangeSummary.items, { untyped: 'No type yet' })
    : null);
  /** Whether the Breakdown box is on screen: not during a search, and not for a range with nothing in it. */
  const breakdownShown = $derived(
    !searching && !summaryError && breakdown !== null && resolution.kind !== 'invalid' && breakdown.itemCount > 0,
  );
  /** The selection the breakdown should describe: the date range and the reload it was read after. */
  const summaryKey = $derived(`${summaryRevision}:${JSON.stringify(resolution.kind === 'invalid' ? 'invalid' : resolution.range)}`);
  // Only while the figures on hand belong to the selection on screen. For the moment a new range is
  // loading there is nothing to print, rather than the last range's figures under the new range's label.
  const summaryCurrent = $derived(rangeSummaryKey === summaryKey);
  const summaryDoc = $derived(rangeSummary && summaryCurrent && resolution.kind !== 'invalid'
    ? expenseSummaryReport({
        rangeLabel: historyRangeLabel(resolution.range),
        preparedOn: toIsoDate(new Date()),
        businessName,
        reports: rangeSummary.reports,
        items: rangeSummary.items,
        level,
      })
    : null);

  function isYearOpen(year: number): boolean {
    return openYears[year] ?? true;
  }

  function toggleYear(year: number): void {
    openYears = { ...openYears, [year]: !isYearOpen(year) };
  }

  async function loadAll(): Promise<void> {
    const db = await getDb();
    const [nextFinalized, nextCancelled, nextUnlocked] = await Promise.all([
      listFinalizedExpenses(db),
      listVoidedExpenses(db),
      unlockedWorkForNote(db),
    ]);
    finalized = nextFinalized;
    cancelled = nextCancelled;
    unlocked = nextUnlocked;
    summaryRevision += 1;
    const nextOpenYears: Record<number, boolean> = {};
    for (const group of groupHistoryRows(nextFinalized, (report) => report.reportDate)) {
      nextOpenYears[group.year] = openYears[group.year] ?? true;
    }
    openYears = nextOpenYears;
  }

  async function loadPage(): Promise<void> {
    loadState = 'loading';
    loadError = '';
    try {
      await loadAll();
      loadState = 'ready';
    } catch (error) {
      loadError = (error as Error).message;
      loadState = 'error';
    }
  }

  onMount(() => {
    void loadPage();
    void loadSettings().then((settings) => { businessName = settings.inspectorName || 'My business'; });
  });

  onDestroy(() => { if (typeof document !== 'undefined') clearPrintRoot(); });

  // Re-read the breakdown whenever the range changes or the report list is reloaded.
  $effect(() => {
    const current = resolution;
    void summaryRevision;
    if (loadState !== 'ready' || current.kind === 'invalid') return;
    const requestId = summaryRequests.begin();
    const key = summaryKey;
    getDb()
      .then((db) => expenseSummaryForRange(db, current.range))
      .then((summary) => {
        if (!summaryRequests.isCurrent(requestId)) return;
        rangeSummary = summary;
        rangeSummaryKey = key;
        rangeSummaryLabel = historyRangeLabel(current.range);
        summaryError = '';
      })
      .catch((error: unknown) => {
        if (!summaryRequests.isCurrent(requestId)) return;
        rangeSummary = null;
        summaryError = errorMessage(error);
      });
  });

  /** Command-P (Control-P on Windows) prints the breakdown, when there is one to print. */
  function onKeydown(event: KeyboardEvent): void {
    if (!isPrintShortcut(event)) return;
    event.preventDefault();
    if (event.repeat) return; // the key is being held down
    void printSummary();
  }

  async function printSummary(): Promise<void> {
    const current = resolution;
    // Only what is on screen: during a search the breakdown, its Print button and this note are hidden.
    if (!breakdownShown || !summaryPaper || !summaryDoc || current.kind === 'invalid' || printing) return;
    actionError = '';
    printNote = '';
    dismissRoutineToast();
    printing = true;
    let printedAs: PrintedAs | null = null;
    try {
      printedAs = await printReport({
        element: summaryPaper,
        report: summaryDoc,
        fileName: summaryFileName(current.range),
        // Said before the PDF is made, which for a long report takes a moment.
        openingAsPdf: () => { printNote = openingAsPdfNote(navigator.userAgent); },
        // It is printed from the app after all, in the app's own print window.
        notOpeningAsPdf: () => { printNote = ''; },
      });
      // The Mac's print dialog is up, on this window: nothing more to say.
      if (printedAs === 'dialog') printNote = '';
    } catch (error) {
      printNote = '';
      actionError = `Couldn't open the print window: ${errorMessage(error)}`;
    } finally {
      // (A PDF handed to another application takes a moment to come forward.)
      if (printedAs === 'pdf') setTimeout(() => { printing = false; }, PDF_REPEAT_GUARD_MS);
      else printing = false;
    }
  }

  // The note is about the breakdown as it was printed: it goes once the breakdown changes.
  $effect(() => {
    void summaryDoc;
    printNote = '';
  });

  async function executeSearch(value: string): Promise<void> {
    await searchLifecycle.run(async () => searchExpenses(await getDb(), value));
  }

  $effect(() => {
    const value = query.trim();
    if (!value) {
      searchLifecycle.clear();
      return;
    }
    void executeSearch(value);
  });

  $effect(() => {
    if (searching && searchState === 'ready' && visibleCancelled.length > 0) {
      cancelledOpen = true;
    }
  });

  async function runAction(key: string, action: () => Promise<void>): Promise<void> {
    if (busyAction) return;
    busyAction = key;
    actionError = '';
    try {
      await action();
    } catch (error) {
      actionError = (error as Error).message;
    } finally {
      busyAction = '';
    }
  }

  function downloadPdf(report: ExpenseListItem): Promise<void> {
    return runAction(`pdf-${report.id}`, async () => {
      const snapshot = await reprintExpenseSnapshot(await getDb(), report.id);
      showSaveToast(await saveExpensePdf(snapshot));
    });
  }

  function duplicate(report: ExpenseListItem): Promise<void> {
    return runAction(`duplicate-${report.id}`, async () => {
      const defaults = defaultInvoicePeriod();
      await duplicateExpenseReport(await getDb(), report.id, {
        year: defaults.year,
        reportDate: defaults.issueDate,
        periodStart: defaults.periodStart,
        periodEnd: defaults.periodEnd,
      });
      await goto('/expenses');
    });
  }

  function restore(report: ExpenseListItem): Promise<void> {
    return runAction(`restore-${report.id}`, async () => {
      await restoreExpenseReport(await getDb(), report.id);
      await loadAll();
      const value = query.trim();
      if (value) await executeSearch(value);
      await tick();
      searchInput?.focus();
    });
  }

  async function clearSearch(): Promise<void> {
    query = '';
    await tick();
    searchInput?.focus();
  }

  async function showCancelled(): Promise<void> {
    cancelledOpen = true;
    await tick();
    const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    document.getElementById('cancelled-expense-reports')?.scrollIntoView({
      behavior: reduceMotion ? 'auto' : 'smooth',
      block: 'start',
    });
    cancelledToggle?.focus();
  }

  async function saveExpenseRangeSummary(
    range: ClosedDateRange | null,
    rangeLabel: string,
    fileName: string,
  ): Promise<void> {
    // As chosen when Export was clicked, not as it may be once the figures have been read.
    const chosenLevel = level;
    const [summary, settings] = await Promise.all([
      expenseSummaryForRange(await getDb(), range),
      loadSettings(),
    ]);
    if (summary.reports.length === 0) {
      throw new Error('No finalized expense reports exist in that date range.');
    }
    showSaveToast(await saveExpenseSummaryPdf({
      rangeLabel,
      preparedOn: toIsoDate(new Date()),
      businessName: settings.inspectorName || 'My business',
      reports: summary.reports,
      items: summary.items,
      level: chosenLevel,
    }, fileName));
  }

  function summaryFileName(range: ClosedDateRange | null): string {
    return range ? `Expense-Summary-${range.start}_to_${range.end}.pdf` : 'Expense-Summary-All-Time.pdf';
  }

  function exportRange(): Promise<void> {
    return runAction('range-export', async () => {
      const resolution = resolveHistoryRange(rangeStart, rangeEnd);
      if (resolution.kind === 'invalid') return;
      const range = resolution.range ? Object.freeze({ ...resolution.range }) : null;
      const rangeLabel = historyRangeLabel(range);
      await saveExpenseRangeSummary(range, rangeLabel, summaryFileName(range));
    });
  }

  function exportYear(year: number): Promise<void> {
    return runAction(`year-export-${year}`, async () => {
      const range = calendarYearRange(year);
      await saveExpenseRangeSummary(
        range,
        historyRangeLabel(range, year),
        `Expense-Summary-${year}.pdf`,
      );
    });
  }
</script>

<svelte:window onkeydown={onKeydown} />

<div class="history-head">
  <div>
    <h1>Expense History</h1>
    <p>Finalized expense reports, kept separately from invoices.</p>
  </div>
  {#if visibleCancelled.length > 0}
    <button
      class="history-cancelled-shortcut"
      onclick={showCancelled}
      aria-controls="cancelled-expense-reports"
    >Cancelled expense reports ({visibleCancelled.length})</button>
  {/if}
</div>

{#if actionError}
  <p class="history-error" role="alert">{actionError}</p>
{/if}
{#if searchError}
  <p class="history-error" role="alert">Search failed: {searchError}</p>
{/if}

{#snippet reportRow(report: ExpenseListItem, allowRestore = false)}
  <li class="history-row">
    <button
      class="history-number"
      onclick={() => goto(`/expense/${report.id}`)}
      title="View expense report #{report.reportNumber}"
    >#{report.reportNumber}</button>
    <span class="history-date">{report.reportDate || 'Date unavailable'}</span>
    <span class="history-amount tnum">{formatDollars(report.totalCents)}</span>
    <span class="history-actions">
      {#if allowRestore}
        <button
          class="primary"
          disabled={!!busyAction}
          onclick={() => restore(report)}
        >{busyAction === `restore-${report.id}` ? 'Restoring…' : 'Restore'}</button>
      {/if}
      <button onclick={() => goto(`/expense/${report.id}`)}>View</button>
      {#if !allowRestore}
        <button disabled={!!busyAction} onclick={() => downloadPdf(report)}>
          {busyAction === `pdf-${report.id}` ? 'Saving…' : 'Download PDF'}
        </button>
        <button disabled={!!busyAction} onclick={() => duplicate(report)}>
          {busyAction === `duplicate-${report.id}` ? 'Opening…' : 'Duplicate'}
        </button>
      {/if}
    </span>
  </li>
{/snippet}

{#snippet notLockedYet()}
  <div class="history-empty not-locked-yet">
    <p>No locked expense reports yet. Your expense report ({unlockedExpensesText(unlocked)}) is not locked yet, so it is not listed here. It is on the New Expense Report page.</p>
    <BigButton onclick={() => goto('/expenses')}>Open the expense report</BigButton>
  </div>
{/snippet}

{#if loadState === 'loading'}
  <p class="history-status" role="status">Loading expense history…</p>
{:else if loadState === 'error'}
  <div class="history-empty">
    <p class="history-error" role="alert">Could not load expense history: {loadError}</p>
    <button class="history-export" onclick={loadPage}>Retry</button>
  </div>
{:else if !hasSourceRecords}
  {#if unlocked.expenses > 0}
    {@render notLockedYet()}
  {:else}
    <div class="history-empty">
      <p>No expense reports yet.</p>
      <BigButton onclick={() => goto('/expenses')}>Make your first expense report</BigButton>
    </div>
  {/if}
{:else}
  {#if finalized.length === 0 && unlocked.expenses > 0}
    {@render notLockedYet()}
  {/if}
  {#if currentYearRollup.count > 0}
    <div class="history-current-summary">
      <strong>In {currentYear}</strong>
      <span><b>{currentYearRollup.count}</b> {currentYearRollup.count === 1 ? 'report' : 'reports'}</span>
      <span class="tnum"><b>{formatDollars(currentYearRollup.totalCents)}</b> total expenses</span>
    </div>
  {/if}

  <div class="history-search" aria-busy={searchState === 'loading'}>
    <input
      type="search"
      bind:value={query}
      bind:this={searchInput}
      aria-label="Search finalized and cancelled expense reports"
      aria-describedby="expense-search-hint"
      placeholder="Search expense reports"
    />
    {#if searching}<button onclick={clearSearch}>Clear</button>{/if}
  </div>
  <p class="history-search-hint" id="expense-search-hint">Search by report number, date, or description.</p>

  <HistoryRangeControls
    bind:start={rangeStart}
    bind:end={rangeEnd}
    exportLabel="Export expense summary"
    busyLabel={busyAction === 'range-export' ? 'Exporting…' : ''}
    actionLocked={!!busyAction}
    onExport={exportRange}
  />

  {#if summaryError}
    <p class="history-error" role="alert">Could not load the expense breakdown: {summaryError}</p>
  {:else if breakdownShown && breakdown}
    <section class="history-breakdown" class:stale={!summaryCurrent} aria-busy={!summaryCurrent}
      aria-labelledby="expense-breakdown-title">
      <header class="history-breakdown-head">
        <h2 id="expense-breakdown-title">Breakdown · {rangeSummaryLabel}</h2>
        <div class="history-presets" role="group" aria-label="Level of detail">
          {#each LEVELS as option (option.key)}
            <button type="button" aria-pressed={level === option.key} onclick={() => (level = option.key)}>
              {option.label}
            </button>
          {/each}
        </div>
      </header>
      {#if breakdown.untypedCount > 0}
        <p class="history-breakdown-warn">
          <span>
            {breakdown.untypedCount} {breakdown.untypedCount === 1 ? 'expense has' : 'expenses have'} no type yet.
          </span>
          <a href="/expense-types/assign">Give {breakdown.untypedCount === 1 ? 'it' : 'them'} a type</a>
        </p>
      {/if}
      <table class="history-breakdown-table tnum">
        <tbody>
          {#each breakdown.sections as section (section.key)}
            <tr class="section">
              <th scope="row">
                {section.label}
                <span class="count">· {section.itemCount} {section.itemCount === 1 ? 'expense' : 'expenses'}</span>
              </th>
              <td>{formatDollars(section.totalCents)}</td>
            </tr>
            {#if level !== 'sections'}
              {#each section.groups as group (group.typeId ?? 'none')}
                {#if section.key !== 'unsorted'}
                  <tr class="type" class:heads-items={level === 'items'}>
                    <th scope="row">
                      <span class:untyped={group.untyped}>{group.label}</span>
                      <span class="count">· {group.items.length}</span>
                    </th>
                    <td>{formatDollars(group.totalCents)}</td>
                  </tr>
                {/if}
                {#if level === 'items'}
                  {#each group.items as item (item.itemId)}
                    <tr class="item">
                      <th scope="row">
                        {item.date ? formatIsoDate(item.date) : 'No date'}
                        <span class="count">· report #{item.reportNumber} ·</span>
                        {item.description}
                      </th>
                      <td>{formatDollars(item.amountCents)}</td>
                    </tr>
                  {/each}
                {/if}
              {/each}
            {/if}
          {/each}
          <tr class="grand">
            <th scope="row">Total expenses</th>
            <td>{formatDollars(breakdown.totalCents)}</td>
          </tr>
        </tbody>
      </table>
      <footer class="history-breakdown-foot">
        <span>The summary PDF and the printout show this same level of detail.</span>
        <button type="button" class="history-export" disabled={!summaryDoc || printing} onclick={printSummary}>{printButtonLabel(summaryDoc)}</button>
      </footer>
      <div class="history-print-note" role="status">{#if printNote}<p>{printNote}</p>{/if}</div>
    </section>
  {/if}

  {#if searching}
    {#if searchState === 'loading'}
      <p class="history-status" role="status">Searching…</p>
    {:else if searchState === 'ready'}
      {#if searchParts.finalized.length > 0}
        <ul class="history-list">
          {#each searchParts.finalized as report (report.id)}
            {@render reportRow(report)}
          {/each}
        </ul>
      {:else}
        <p class="history-status">No active expense reports match “{query}”.</p>
      {/if}
    {/if}
  {:else if grouped.length > 0}
    {#each grouped as group (group.year)}
      <section class="history-year">
        <div class="history-year-bar">
          <button
            class="history-year-toggle"
            onclick={() => toggleYear(group.year)}
            aria-expanded={isYearOpen(group.year)}
            aria-controls={`expense-year-${group.year}`}
          >
            <span class="history-year-label">
              <span aria-hidden="true">{isYearOpen(group.year) ? '▾' : '▸'}</span>
              {group.year === 0 ? 'Date unavailable' : group.year}
            </span>
            <span class="history-chips">
              <span class="history-chip">{group.rollup.count} {group.rollup.count === 1 ? 'report' : 'reports'}</span>
              <span class="history-chip tnum">{formatDollars(group.rollup.totalCents)} total</span>
            </span>
          </button>
          {#if group.year !== 0}
            <button
              class="history-export"
              disabled={!!busyAction}
              onclick={() => exportYear(group.year)}
            >{busyAction === `year-export-${group.year}` ? 'Exporting…' : `Export ${group.year} summary`}</button>
          {/if}
        </div>
        {#if isYearOpen(group.year)}
          <ul class="history-list" id={`expense-year-${group.year}`}>
            {#each group.reports as report (report.id)}
              {@render reportRow(report)}
            {/each}
          </ul>
        {/if}
      </section>
    {/each}
  {:else}
    <p class="history-status">No active expense reports fall within this date range.</p>
  {/if}

  {#if visibleCancelled.length > 0}
    <section
      class="history-year history-cancelled"
      id="cancelled-expense-reports"
      aria-labelledby="cancelled-expense-reports-toggle"
    >
      <button
        id="cancelled-expense-reports-toggle"
        class="history-year-toggle"
        bind:this={cancelledToggle}
        onclick={() => (cancelledOpen = !cancelledOpen)}
        aria-expanded={cancelledOpen}
        aria-controls="cancelled-expense-list"
      >
        <span class="history-year-label">
          <span aria-hidden="true">{cancelledOpen ? '▾' : '▸'}</span> Cancelled expense reports
        </span>
        <span class="history-chips">
          <span class="history-chip">{visibleCancelled.length} cancelled</span>
        </span>
      </button>
      {#if cancelledOpen}
        <ul class="history-list" id="cancelled-expense-list">
          {#each visibleCancelled as report (report.id)}
            {@render reportRow(report, true)}
          {/each}
        </ul>
      {/if}
    </section>
  {/if}
{/if}

{#if summaryDoc}
  <!-- Off-screen source for Print: the same report the summary PDF is built from. -->
  <div hidden><ReportPaper doc={summaryDoc} bind:element={summaryPaper} /></div>
{/if}
