<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import ReportPaper from '$lib/components/ReportPaper.svelte';
  import { getDb } from '$lib/db';
  import { NOTHING_UNLOCKED, unlockedWorkForNote } from '$lib/db/unlocked-repo';
  import { listYearEndYears, loadYearEndInput } from '$lib/db/year-end-repo';
  import { formatInvoiceNumberList } from '$lib/earlierInvoices';
  import { createLatestRequestGate } from '$lib/history/history';
  import { saveYearEndPdf } from '$lib/pdf/generate';
  import {
    YEAR_END_FULL_DETAIL,
    YEAR_END_SUMMARY_ONLY,
    buildYearEndReport,
    type YearEndInput,
    type YearEndOptions,
  } from '$lib/report/yearEndReport';
  import { loadSettings } from '$lib/stores/settings';
  import { dismissRoutineToast, showSaveToast } from '$lib/stores/toast';
  import { toIsoDate } from '$lib/ui/date';
  import { unlockedExpensesText, unlockedTripsText } from '$lib/unlocked';
  import { errorMessage } from '$lib/ui/errorMessage';
  import { clearPrintRoot } from '$lib/ui/printReport';
  import { PDF_REPEAT_GUARD_MS, openingAsPdfNote, printButtonLabel, printReport, type PrintedAs } from '$lib/ui/printReportDoc';
  import { isPrintShortcut } from '$lib/ui/printShortcut';
  import '$lib/styles/history.css';

  type LoadState = 'loading' | 'ready' | 'error';

  const currentYear = new Date().getFullYear();
  let loadState = $state<LoadState>('loading');
  let loadError = $state('');
  let years = $state<number[]>([currentYear]);
  let year = $state(currentYear);
  let input = $state<YearEndInput | null>(null);
  /** Expenses and trips on reports not locked yet. The report leaves them out, so the page says so. */
  let unlocked = $state(NOTHING_UNLOCKED);
  let options = $state<YearEndOptions>({ ...YEAR_END_FULL_DETAIL });
  let saving = $state(false);
  let printing = $state(false);
  let actionError = $state('');
  /** Where the printout is going, when it opens in the PDF viewer rather than in a print window. */
  let printNote = $state('');
  let paper = $state<HTMLElement>();
  const requests = createLatestRequestGate();

  const report = $derived(input ? buildYearEndReport(input, options) : null);
  // While another year is loading, the report on screen is still the previous year's: not to be printed or saved.
  const reportReady = $derived(report !== null && loadState === 'ready');
  // The note is about the report as it was printed: it goes once the report changes.
  $effect(() => {
    void report;
    printNote = '';
  });
  const missing = $derived(input?.missingInvoiceSeqs ?? []);
  const untypedCount = $derived(input?.expenses.untypedCount ?? 0);
  const nothingRecorded = $derived(
    input !== null
      && input.invoices.length === 0
      && input.expenses.itemCount === 0
      && input.mileage.reportCount === 0,
  );

  async function loadYear(target: number): Promise<void> {
    const requestId = requests.begin();
    loadState = 'loading';
    loadError = '';
    try {
      const [db, settings] = await Promise.all([getDb(), loadSettings()]);
      const [nextYears, nextInput, nextUnlocked] = await Promise.all([
        listYearEndYears(db, currentYear),
        loadYearEndInput(db, target, {
          preparedOn: toIsoDate(new Date()),
          businessName: settings.inspectorName || 'My business',
        }),
        unlockedWorkForNote(db),
      ]);
      if (!requests.isCurrent(requestId)) return;
      unlocked = nextUnlocked;
      years = nextYears.includes(target) ? nextYears : [...nextYears, target].sort((a, b) => b - a);
      input = nextInput;
      loadState = 'ready';
    } catch (error) {
      if (!requests.isCurrent(requestId)) return;
      // Never leave another year's report on screen to be printed or saved by mistake.
      input = null;
      loadError = errorMessage(error);
      loadState = 'error';
    }
  }

  onMount(() => { void loadYear(year); });
  onDestroy(() => { if (typeof document !== 'undefined') clearPrintRoot(); });

  function chooseYear(event: Event): void {
    year = Number((event.currentTarget as HTMLSelectElement).value);
    void loadYear(year);
  }

  function usePreset(preset: Readonly<YearEndOptions>): void {
    options = { ...preset };
  }

  const matches = (preset: Readonly<YearEndOptions>) =>
    (Object.keys(preset) as Array<keyof YearEndOptions>).every((key) => options[key] === preset[key]);

  /** Command-P (Control-P on Windows) prints the report, as the Print button does. */
  function onKeydown(event: KeyboardEvent): void {
    if (!isPrintShortcut(event)) return;
    event.preventDefault();
    if (event.repeat) return; // the key is being held down
    void print();
  }

  async function print(): Promise<void> {
    if (!paper || !report || !input || !reportReady || printing) return;
    actionError = '';
    printNote = '';
    dismissRoutineToast();
    printing = true;
    let printedAs: PrintedAs | null = null;
    try {
      printedAs = await printReport({
        element: paper,
        report,
        fileName: `Year-End-Report-${input.year}.pdf`,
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

  async function downloadPdf(): Promise<void> {
    if (!report || !input || !reportReady || saving) return;
    saving = true;
    actionError = '';
    printNote = '';
    try {
      showSaveToast(await saveYearEndPdf(report, input.year));
    } catch (error) {
      actionError = `Couldn't save the PDF: ${errorMessage(error)}`;
    } finally {
      saving = false;
    }
  }
</script>

<svelte:window onkeydown={onKeydown} />

<div class="history-head">
  <div>
    <h1>Year-End Report</h1>
    <p>One document for your accountant: every invoice and every expense for the year.</p>
  </div>
</div>

<fieldset class="controls">
  <legend>What goes in the report</legend>
  <div class="row">
    <label class="year">
      <span>Year</span>
      <select value={String(year)} onchange={chooseYear}>
        {#each years as option (option)}<option value={String(option)}>{option}</option>{/each}
      </select>
    </label>
    <div class="presets" aria-label="Level of detail">
      <button type="button" aria-pressed={matches(YEAR_END_SUMMARY_ONLY)}
        onclick={() => usePreset(YEAR_END_SUMMARY_ONLY)}>Summary only</button>
      <button type="button" aria-pressed={matches(YEAR_END_FULL_DETAIL)}
        onclick={() => usePreset(YEAR_END_FULL_DETAIL)}>Full detail</button>
    </div>
    <div class="actions">
      <button type="button" class="secondary" disabled={!reportReady || printing} onclick={print}>{printButtonLabel(report)}</button>
      <button type="button" class="primary" disabled={!reportReady || saving} onclick={downloadPdf}>
        {saving ? 'Saving…' : 'Download PDF'}
      </button>
    </div>
  </div>
  <div class="checks">
    <label><input type="checkbox" bind:checked={options.invoiceList} /> List every invoice</label>
    <label><input type="checkbox" bind:checked={options.clientBreakdown} /> Income by client</label>
    <label><input type="checkbox" bind:checked={options.expenseItems} /> List every expense</label>
    <label><input type="checkbox" bind:checked={options.mileage} /> Kilometres driven</label>
  </div>
</fieldset>

{#if actionError}<p class="history-error" role="alert">{actionError}</p>{/if}
<div role="status">{#if printNote}<p class="history-status print-note">{printNote}</p>{/if}</div>

{#if loadState === 'error'}
  <div class="history-empty">
    <p class="history-error" role="alert">Could not load the year-end report: {loadError}</p>
    <button class="history-export" onclick={() => loadYear(year)}>Retry</button>
  </div>
{:else if !report || !input}
  <p class="history-status" role="status">Loading the {year} report…</p>
{:else}
  {#if nothingRecorded}
    <p class="notice">
      {unlocked.expenses > 0 || unlocked.trips > 0 || unlocked.invoiceRows > 0
        ? `Nothing has been locked for ${input.year} yet, so every figure below is zero.`
        : `Nothing is recorded for ${input.year} yet, so every figure below is zero.`}
    </p>
  {/if}
  {#if missing.length > 0}
    <div class="notice warn" role="status">
      <span>
        {input.year} invoice {missing.length === 1 ? 'number' : 'numbers'} {formatInvoiceNumberList(missing)}
        {missing.length === 1 ? 'is' : 'are'} not recorded, so the income below may be incomplete.
      </span>
      <button type="button" onclick={() => goto(`/history?earlier=${input?.year}`)}>Add earlier invoices</button>
    </div>
  {/if}
  {#if unlocked.expenses > 0}
    <div class="notice warn" role="status">
      <span>
        Your expense report ({unlockedExpensesText(unlocked)}) is not locked yet, so it is not in this report.
        Once locked, it counts in the year of its report date.
      </span>
      <button type="button" onclick={() => goto('/expenses')}>Open the expense report</button>
    </div>
  {/if}
  {#if unlocked.trips > 0}
    <div class="notice warn" role="status">
      <span>
        Your mileage report ({unlockedTripsText(unlocked)}) is not locked yet, so it is not in this report.
        Once locked, it counts in the year of its report date.
      </span>
      <button type="button" onclick={() => goto('/mileage-reports')}>Open the mileage report</button>
    </div>
  {/if}
  {#if untypedCount > 0}
    <div class="notice warn" role="status">
      <span>
        {untypedCount} {untypedCount === 1 ? 'expense has' : 'expenses have'} no type yet and
        {untypedCount === 1 ? 'is' : 'are'} listed under “Other” or as not sorted.
      </span>
      <button type="button" onclick={() => goto('/expense-types/assign')}>
        Give {untypedCount === 1 ? 'it' : 'them'} a type
      </button>
    </div>
  {/if}
  <div class="stage" aria-busy={loadState === 'loading'}>
    <ReportPaper doc={report} bind:element={paper} />
  </div>
{/if}

<style>
  .controls { margin: 0 0 var(--sp-6); padding: var(--sp-3) var(--sp-4) var(--sp-4); background: var(--bg-surface); border: 1px solid var(--border); border-radius: var(--r-md); }
  legend { padding: 0 var(--sp-1); color: var(--text-secondary); font-size: var(--fs-sm); font-weight: 700; }
  .row { display: flex; align-items: flex-end; gap: var(--sp-3) var(--sp-4); flex-wrap: wrap; }
  .year { display: flex; flex-direction: column; gap: var(--sp-1); color: var(--text-secondary); font-size: var(--fs-sm); font-weight: 600; }
  select { min-height: var(--target); padding: 0 var(--sp-3); border: 1px solid var(--border-strong); border-radius: var(--r-sm); background: var(--bg-surface); }
  .presets, .actions { display: flex; gap: var(--sp-2); flex-wrap: wrap; }
  .actions { margin-left: auto; }
  button { min-height: var(--target); padding: 0 var(--sp-4); border: 1px solid var(--border-strong); border-radius: var(--r-sm); background: var(--bg-surface); color: var(--accent-strong); font-size: var(--fs-sm); font-weight: 600; cursor: pointer; }
  button:hover:not(:disabled) { background: var(--accent-tint); }
  button:disabled { opacity: .55; cursor: default; }
  button[aria-pressed='true'], button.primary { color: #fff; background: var(--accent-fill); border-color: var(--accent-fill); }
  button.primary:hover:not(:disabled) { color: #fff; background: var(--accent-fill-hover); }
  .checks { display: flex; flex-wrap: wrap; gap: var(--sp-2) var(--sp-6); margin-top: var(--sp-4); }
  .checks label { display: inline-flex; align-items: center; gap: var(--sp-2); min-height: var(--target); cursor: pointer; }
  .checks input { width: 22px; height: 22px; accent-color: var(--accent-fill); }
  .notice { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3) var(--sp-4); flex-wrap: wrap; margin: 0 0 var(--sp-4); padding: var(--sp-3) var(--sp-4); border: 1px solid var(--border); border-radius: var(--r-md); background: var(--accent-tint); color: var(--text-secondary); }
  .notice.warn { background: var(--amber-50); border-color: var(--amber-600); color: var(--text-primary); }
  .print-note { margin: 0 0 var(--sp-4); }
  .stage { padding: var(--sp-6); border-radius: var(--r-md); background: var(--bg-sunken); }
  .stage[aria-busy='true'] { opacity: .6; }
  @media (max-width: 900px) {
    .actions { margin-left: 0; }
    .stage { padding: var(--sp-3); }
  }
</style>
