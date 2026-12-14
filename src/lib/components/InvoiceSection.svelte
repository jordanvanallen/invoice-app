<script lang="ts">
  import FuzzyCombobox from './FuzzyCombobox.svelte';
  import DatePicker from './DatePicker.svelte';
  import { formatDollars } from '$lib/money';
  import { mileageApprovalText, hasCompleteMileageApproval } from '$lib/mileageApproval';
  import { canonicalInvoiceMoneyInput, invoiceMoneyInputTransition } from '$lib/ui/format';
  import type { ComboboxAddNewResult } from '$lib/ui/combobox';
  import { formatIsoDate, normalizeVin8, isValidIsoDate, invoiceRowWarnings } from '$lib/validation';
  import type { CatalogEntry } from '$lib/db/catalog-repo';
  import { newRow, type EditorRow } from '$lib/ui/editorRow';
  import { tick } from 'svelte';

  let {
    title,
    tone,
    addLabel,
    rows = $bindable([]),
    clients,
    locations,
    approvers,
    addClient,
    addLocation,
    addApprover,
    defaultFeeCents,
    dateDefault,
    periodStart,
    periodEnd,
    dupInspections,
    dupVins,
    billedVins = {},
    billedInspections = {},
  }: {
    title: string;
    tone: 'completed' | 'noshow';
    addLabel: string;
    rows?: EditorRow[];
    clients: CatalogEntry[];
    locations: CatalogEntry[];
    approvers: CatalogEntry[];
    addClient: (name: string) => Promise<number>;
    addLocation: (name: string) => Promise<number>;
    addApprover: (name: string) => Promise<ComboboxAddNewResult>;
    defaultFeeCents: number;
    dateDefault: string;
    periodStart: string;
    periodEnd: string;
    /** Identifiers repeated across completed rows of this invoice. */
    dupInspections: Set<string>;
    dupVins: Set<string>;
    /** vin8 / inspection# -> invoice number a completed row was already billed on (finalized invoices) */
    billedVins?: Record<string, string>;
    billedInspections?: Record<string, string>;
  } = $props();

  // Identifier notes apply to completed rows only; no-shows may repeat a VIN / inspection #.
  function rowWarnings(row: EditorRow): string[] {
    return invoiceRowWarnings(row, {
      dupInspections, dupVins,
      billed: { vins: billedVins, inspections: billedInspections },
      periodStart, periodEnd,
    });
  }

  let undo = $state<{ row: EditorRow; index: number } | null>(null);
  let undoTimer: ReturnType<typeof setTimeout> | null = null;

  const subtotal = $derived(
    rows.reduce((acc, r) => acc + r.feeCents + r.mileageCents, 0),
  );

  function addRow(): number {
    const date = rows.at(-1)?.date || dateDefault;
    const r = newRow(tone, defaultFeeCents, date);
    rows = [...rows, r];
    return r.uid;
  }
  /** Enter on the last field: add a row and focus its first input (fast keyboard entry). */
  async function addAndFocusNext() {
    const uid = addRow();
    await tick();
    const el = document.getElementById(`row-${uid}`);
    (el?.querySelector('input') as HTMLInputElement | null)?.focus();
  }
  function removeRow(i: number) {
    undo = { row: rows[i], index: i };
    rows = rows.filter((_, j) => j !== i);
    if (undoTimer) clearTimeout(undoTimer);
    undoTimer = setTimeout(() => (undo = null), 8000);
  }
  function undoDelete() {
    if (!undo) return;
    const next = [...rows];
    next.splice(undo.index, 0, undo.row);
    rows = next;
    undo = null;
  }
  function onFee(i: number, event: Event) {
    const row = rows[i];
    const next = invoiceMoneyInputTransition(
      row.feeCents,
      (event.currentTarget as HTMLInputElement).value,
    );
    row.feeText = next.text;
    row.feeCents = next.cents;
  }
  function onMileage(i: number, event: Event) {
    const row = rows[i];
    const next = invoiceMoneyInputTransition(
      row.mileageCents,
      (event.currentTarget as HTMLInputElement).value,
    );
    row.mileageText = next.text;
    row.mileageCents = next.cents;
    if (next.becamePositive) {
      row.approvalCollapsed = false;
    }
  }
  // Tidy the display to 2 decimals once the user leaves the field.
  function blurFee(i: number) { rows[i].feeText = canonicalInvoiceMoneyInput(rows[i].feeCents); }
  function blurMileage(i: number) { rows[i].mileageText = canonicalInvoiceMoneyInput(rows[i].mileageCents, true); }
</script>

<section class="card {tone}">
  <header>
    <h2>{title}</h2>
    <span class="meta tnum">{rows.length} {rows.length === 1 ? 'row' : 'rows'} · {formatDollars(subtotal)}</span>
  </header>

  <div class="cols">
    <span>Inspection #</span><span>Client</span><span>Location</span>
    <span>Date</span><span>Last 8 of VIN</span>
    <span class="right">Mileage ($)</span>
    <span class="right">Fee</span><span></span>
  </div>

  {#each rows as row, i (row.uid)}
    {@const warns = rowWarnings(row)}
    {@const approvalComplete = hasCompleteMileageApproval(row)}
    {@const approvalText = mileageApprovalText(row)}
    {@const approverInvalid = row.mileageCents > 0
      && (row.mileageApproverId === null || !row.mileageApproverName.trim())}
    {@const approvalDateInvalid = row.mileageCents > 0
      && !isValidIsoDate(row.mileageApprovalDate)}
    {@const approvalExpanded = !approvalComplete || !row.approvalCollapsed}
    <div class="row" id="row-{row.uid}">
      <!-- Each field sits in a cell with its own label. In a wide window the cells dissolve into one
           line under the column headings; in a narrower one, or with larger text, they wrap onto two
           or three labelled lines (see the styles). The order, and so the Tab order, never changes. -->
      <div class="cell c-number">
        <span class="cell-label" aria-hidden="true">Inspection #</span>
        <input id={`inspection-number-${row.uid}`} class="tnum" placeholder="Inspection #" bind:value={row.inspectionNumber} />
      </div>
      <div class="cell c-client">
        <span class="cell-label" aria-hidden="true">Client</span>
        <FuzzyCombobox label="" ariaLabel="Client" noun="client" entries={clients} onAddNew={addClient}
          inputId={`client-${row.uid}`} bind:selectedId={row.clientId} bind:text={row.clientName} />
      </div>
      <div class="cell c-location">
        <span class="cell-label" aria-hidden="true">Location</span>
        <FuzzyCombobox label="" ariaLabel="Location" noun="location" entries={locations} onAddNew={addLocation}
          inputId={`location-${row.uid}`} bind:selectedId={row.locationId} bind:text={row.location} />
      </div>
      <div class="cell c-date">
        <span class="cell-label" aria-hidden="true">Date</span>
        <DatePicker block bind:value={row.date} ariaLabel="Inspection date" fieldId={`inspection-date-${row.uid}`} />
      </div>
      <div class="cell c-vin">
        <span class="cell-label" aria-hidden="true">Last 8 of VIN</span>
        <input id={`vin8-${row.uid}`} class="tnum vin" placeholder="8 chars" value={row.vin8} aria-label="Last 8 of VIN"
          oninput={(e) => (row.vin8 = normalizeVin8((e.currentTarget as HTMLInputElement).value))} />
      </div>
      <div class="cell c-mileage">
        <span class="cell-label right" aria-hidden="true">Mileage ($)</span>
        <input class="tnum right" type="text" inputmode="decimal" placeholder="0.00" aria-label="Mileage in dollars"
          value={row.mileageText} oninput={(event) => onMileage(i, event)} onblur={() => blurMileage(i)} />
      </div>
      <div class="cell c-fee">
        <span class="cell-label right" aria-hidden="true">Fee</span>
        <input class="tnum right fee" type="text" inputmode="decimal" aria-label="Fee in dollars"
          value={row.feeText} oninput={(event) => onFee(i, event)} onblur={() => blurFee(i)}
          onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addAndFocusNext(); } }} />
      </div>
      <div class="cell c-del">
        <button class="del" title="Remove this row" onclick={() => removeRow(i)} aria-label="Remove row">✕</button>
      </div>
      {#if warns.length}
        <div class="warns">
          {#each warns as w}<span>⚠ {w}</span>{/each}
        </div>
      {/if}
      {#if row.mileageCents > 0}
        <div class="approval-strip" class:collapsed={!approvalExpanded}>
          {#if approvalComplete}
            <button
              type="button"
              class="approval-summary"
              aria-expanded={!row.approvalCollapsed}
              aria-controls="mileage-approval-{row.uid}"
              onclick={() => (row.approvalCollapsed = !row.approvalCollapsed)}
            >
              <span>Approved by {row.mileageApproverName.trim()} · <span class="nw">{formatIsoDate(row.mileageApprovalDate)}</span></span>
              <span class="approval-action">{row.approvalCollapsed ? 'Edit approval' : 'Collapse approval'}</span>
            </button>
          {:else}
            <h3>Mileage approval required</h3>
          {/if}

          <div class="approval-panel" id="mileage-approval-{row.uid}">
            {#if approvalExpanded}
              <div class="approval-fields">
                <FuzzyCombobox
                  label="Approved by"
                  noun="approver"
                  entries={approvers}
                  onAddNew={addApprover}
                  inputId={`mileage-approver-${row.uid}`}
                  required
                  invalid={approverInvalid}
                  error={approverInvalid ? 'Select a saved approver or choose Add new approver.' : ''}
                  onEdited={() => (row.approvalCollapsed = false)}
                  bind:selectedId={row.mileageApproverId}
                  bind:text={row.mileageApproverName}
                />
                <div class="approval-date">
                  <span class="approval-label">Approval date</span>
                  <DatePicker
                    block
                    bind:value={row.mileageApprovalDate}
                    ariaLabel="Mileage approval date"
                    fieldId={`mileage-approval-date-${row.uid}`}
                    required
                    invalid={approvalDateInvalid}
                    errorId={approvalDateInvalid ? `mileage-approval-date-${row.uid}-error` : ''}
                    onChange={() => (row.approvalCollapsed = false)}
                  />
                  {#if approvalDateInvalid}
                    <p class="approval-error" id="mileage-approval-date-{row.uid}-error">Choose a valid approval date.</p>
                  {/if}
                </div>
              </div>
            {/if}
          </div>
        </div>
      {/if}
    </div>
  {/each}

  {#if undo}
    <div class="undo">Row removed. <button onclick={undoDelete}>Undo</button></div>
  {/if}

  <button class="add" onclick={addRow}>+ {addLabel}</button>
</section>

<style>
  .card { background: var(--bg-surface); border: 1px solid var(--border); border-radius: var(--r-lg); overflow: visible; container-type: inline-size; }
  .card:focus-within { position: relative; z-index: 30; }
  header { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-1) var(--sp-4); flex-wrap: wrap; padding: var(--sp-3) var(--sp-4); border-radius: calc(var(--r-lg) - 1px) calc(var(--r-lg) - 1px) 0 0; }
  .completed header { background: var(--accent-tint); }
  .noshow header { background: var(--amber-50); }
  h2 { font-size: var(--fs-lg); font-weight: 600; margin: 0; }
  .meta { color: var(--text-secondary); font-weight: 600; white-space: nowrap; }
  /* Both sections share the same eight fields (mileage applies to all rows).
     How they are laid out depends on how much room the card has FOR THE TEXT SIZE IN USE: the
     container queries below are in em, which a container query measures against the card's own
     font size, so Large and Extra-large text move to a roomier layout sooner.
       narrow:  three labelled lines   number, client / location, date / VIN, mileage, fee, ✕
       medium:  two labelled lines     number, client, location / date, VIN, mileage, fee, ✕
       wide:    one line under the column headings */
  .card { font-size: var(--fs-base); }
  .cols, .row { gap: var(--sp-2); align-items: start; padding: var(--sp-2) var(--sp-4); }
  /* In the wrapped layouts the row is a wrapping flex line. Each field's starting width (the third
     number) decides where the lines break; what is left of a line is shared out by the first number,
     which follows what each field holds: a VIN is eight wide capitals, a fee a few digits. */
  .row { display: flex; flex-wrap: wrap; }
  .cols { display: none; background: var(--bg-sunken); font-size: var(--fs-xs); text-transform: uppercase; letter-spacing: .4px; color: var(--text-secondary); }
  .cell { display: flex; flex-direction: column; gap: var(--sp-1); min-width: 0; }
  .cell-label { color: var(--text-secondary); font-size: var(--fs-xs); font-weight: 600; letter-spacing: .4px; text-transform: uppercase; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .c-number { flex: 10 1 35%; }
  .c-client { flex: 14 1 50%; }
  .c-location { flex: 14 1 50%; }
  .c-date { flex: 10 1 35%; }
  .c-vin { flex: 146 1 30%; }
  .c-mileage { flex: 114 1 24%; }
  .c-fee { flex: 104 1 20%; }
  .c-del { flex: none; width: calc(44px * var(--fs-scale)); align-self: end; }
  .warns, .approval-strip { flex: none; width: 100%; }
  /* The three short fields share the last line: a little less padding leaves room for every character. */
  .row .c-vin input, .row .c-mileage input, .row .c-fee input { padding: 0 8px; }
  @container (min-width: 35em) {
    .c-number { flex: 6 1 20%; }
    .c-client, .c-location { flex: 9 1 30%; }
    .c-date { flex: 8 1 28%; }
    .c-vin { flex: 6 1 21%; }
    .c-mileage, .c-fee { flex: 5 1 17%; }
    .row .c-vin input, .row .c-mileage input, .row .c-fee input { padding: 0 12px; }
  }
  @container (min-width: 72em) {
    .cols, .row { display: grid; grid-template-columns: 1fr 1.5fr 1.15fr 0.9fr 0.95fr 0.7fr 0.7fr calc(44px * var(--fs-scale)); }
    .cell { display: contents; }
    .cell-label { display: none; }
  }
  /* Inset each label to match the input text below it (input border 1px + padding 12px). */
  .cols span { padding: 0 13px; }
  .row { border-top: 1px solid var(--border); }
  .row input { height: var(--input-h); padding: 0 12px; font-size: var(--fs-base); border: 1px solid var(--border); border-radius: var(--r-sm); background: var(--bg-surface); width: 100%; }
  .right { text-align: right; }
  input.right { text-align: right; }
  .del { width: 100%; height: var(--input-h); border: 1px solid var(--border); border-radius: var(--r-sm); background: var(--bg-surface); color: var(--text-muted); cursor: pointer; }
  .del:hover { color: var(--red-600); border-color: var(--red-600); }
  .add { width: 100%; min-height: 48px; border: none; border-top: 1px solid var(--border); background: var(--bg-surface); color: var(--accent-strong); font-size: var(--fs-base); font-weight: 600; cursor: pointer; }
  .card > .add { border-radius: 0 0 calc(var(--r-lg) - 1px) calc(var(--r-lg) - 1px); }
  .add:hover { background: var(--accent-tint); }
  .warns { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: var(--sp-3); padding-top: var(--sp-1); }
  .warns span { color: var(--amber-600); font-size: var(--fs-sm); }
  .approval-strip { grid-column: 1 / -1; min-width: 0; margin-top: var(--sp-1); padding: var(--sp-3); border: 1px solid var(--border); border-radius: var(--r-md); background: var(--bg-sunken); }
  .approval-strip.collapsed { padding: 0; background: var(--bg-surface); }
  .approval-strip h3 { margin: 0 0 var(--sp-3); color: var(--amber-600); font-size: var(--fs-base); font-weight: 700; }
  .approval-summary { width: 100%; min-height: var(--target); display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3); padding: var(--sp-2) var(--sp-3); border: none; border-radius: var(--r-md); background: transparent; color: var(--accent-strong); font-weight: 700; text-align: left; cursor: pointer; }
  .approval-summary:hover { background: var(--accent-tint); }
  .approval-action { flex: none; color: var(--text-secondary); font-size: var(--fs-sm); font-weight: 600; }
  .approval-fields { display: grid; grid-template-columns: minmax(15rem, 1fr) minmax(12rem, .7fr); gap: var(--sp-4); align-items: start; }
  .approval-summary + .approval-panel > .approval-fields { margin-top: var(--sp-3); }
  .approval-date { min-width: 0; display: flex; flex-direction: column; gap: var(--sp-2); }
  .approval-label { color: var(--text-secondary); font-size: var(--fs-sm); font-weight: 600; }
  .approval-error { margin: 0; color: var(--amber-600); font-size: var(--fs-sm); }
  .undo { display: flex; align-items: center; gap: var(--sp-3); padding: var(--sp-2) var(--sp-4); background: var(--bg-sunken); color: var(--text-secondary); border-top: 1px solid var(--border); }
  .undo button { min-height: 36px; padding: 0 var(--sp-3); border: 1px solid var(--border-strong); border-radius: var(--r-sm); background: var(--bg-surface); color: var(--accent-strong); font-weight: 600; cursor: pointer; }

  @container (max-width: 48rem) {
    .approval-fields { grid-template-columns: minmax(0, 1fr); }
  }
</style>
