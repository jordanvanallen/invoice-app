<script lang="ts">
  import { onMount, tick } from 'svelte';
  import InvoiceSection from '$lib/components/InvoiceSection.svelte';
  import StatusPill from '$lib/components/StatusPill.svelte';
  import SaveStatusChip from '$lib/components/SaveStatusChip.svelte';
  import BigButton from '$lib/components/BigButton.svelte';
  import ConfirmDialog from '$lib/components/ConfirmDialog.svelte';
  import DatePicker from '$lib/components/DatePicker.svelte';
  import InvoiceView from '$lib/components/InvoiceView.svelte';
  import { loadSettings } from '$lib/stores/settings';
  import { loadClients, loadLocations, loadApprovers, addClient as addClientDb, addLocation as addLocationDb, addApprover as addApproverDb } from '$lib/stores/catalog';
  import { getDb } from '$lib/db';
  import { createDraft, getOrCreateLatestDraft, loadDraft, saveDraft, saveDraftInDateOrder, listDrafts, deleteDraft, finalizeInvoice, peekNextSeq, loadBilledHistory, type BilledHistory, type DraftListItem, type SaveableDraft } from '$lib/db/invoice-repo';
  import { earlierInvoiceCeiling, takenSeqs } from '$lib/db/numbering-repo';
  import { formatInvoiceNumber } from '$lib/numbering';
  import { computeTotals } from '$lib/totals';
  import { buildFinalizedSnapshot } from '$lib/snapshot';
  import { sortInvoiceSections } from '$lib/lineOrder';
  import { defaultInvoicePeriod } from '$lib/ui/date';
  import { prepareInvoicePreview } from '$lib/ui/preview';
  import { saveInvoicePdf } from '$lib/pdf/generate';
  import { showSaveToast } from '$lib/stores/toast';
  import { backupNow } from '$lib/stores/backup';
  import { invoiceFinalizeBlockers, findDuplicates, type InvoiceFinalizeField } from '$lib/validation';
  import { formatDollars } from '$lib/money';
  import { bpToPercentInput } from '$lib/ui/format';
  import { addAndRefreshComboboxEntry, type ComboboxAddNewResult } from '$lib/ui/combobox';
  import {
    draftSeqForPersistence,
    draftSeqUpdateForPersistence,
    resolveInvoiceSequenceState,
    defaultInvoiceSequence,
    type AutoInvoiceSequence,
  } from '$lib/ui/invoiceSequence';
  import {
    createAutosaveController,
    flushPendingAutosave,
    settleAutosaveBeforeManualSave,
    type AutosaveController,
  } from '$lib/ui/autosave';
  import { guardDraftNavigation } from '$lib/ui/guardDraftNavigation';
  import { handleAutosavingWindowCloseRequest } from '$lib/ui/windowClose';
  import type { Settings, DraftInvoice, FinalizedSnapshot } from '$lib/types';
  import type { CatalogEntry } from '$lib/db/catalog-repo';
  import { toEditorRow, type EditorRow } from '$lib/ui/editorRow';
  import { revealAndFocus } from '$lib/ui/reveal';
  import { dock, showDockMessage } from '$lib/ui/dock';

  let loaded = $state(false);
  let settings = $state<Settings | null>(null);
  let clients = $state<CatalogEntry[]>([]);
  let locations = $state<CatalogEntry[]>([]);
  let approvers = $state<CatalogEntry[]>([]);
  // VINs / inspection #s on completed rows of finalized invoices — for the double-billing guard.
  let billed = $state<BilledHistory>({ vins: {}, inspections: {} });

  let invoiceId = $state<number | null>(null);
  let savedDrafts = $state<DraftListItem[]>([]);
  let switchingDraft = $state(false);
  let draftRecoveryError = $state('');
  let draftToDiscard = $state<DraftListItem | null>(null);
  let saveState = $state<'idle' | 'saving' | 'saved' | 'error'>('idle');
  let savedAt = $state('');

  let issueDate = $state('');
  let periodStart = $state('');
  let periodEnd = $state('');
  let invoiceSeqText = $state('');
  let takenSequences = $state<number[]>([]);
  let takenSequencesYear = $state<number | null>(null);
  let earlierThrough = $state(0);
  let todayIso = $state('');
  let completed = $state<EditorRow[]>([]);
  let noshow = $state<EditorRow[]>([]);

  let unlisten: (() => void) | null = null;
  let autosave: AutosaveController | null = null;
  let lastSavedJson = '';
  let leaveMessage = $state('');
  let leaving = $state(false);

  function invoiceYear(): number {
    return Number(issueDate.slice(0, 4)) || new Date().getFullYear();
  }

  function buildDraft(): DraftInvoice {
    return {
      seq: draftSeqForPersistence(seqState),
      year: invoiceYear(),
      issueDate, periodStart, periodEnd,
      // Persisted columns only — exclude editor-only fields (uid, feeText, mileageText)
      // so reformatting the fee/mileage text on blur doesn't churn the autosave.
      lines: [...completed, ...noshow].map((l, i) => ({
        type: l.type, position: i, inspectionNumber: l.inspectionNumber,
        clientId: l.clientId, clientName: l.clientName, locationId: l.locationId,
        location: l.location, date: l.date, vin8: l.vin8,
        mileageCents: l.mileageCents, mileageApproverId: l.mileageApproverId,
        mileageApproverName: l.mileageApproverName, mileageApprovalDate: l.mileageApprovalDate,
        feeCents: l.feeCents,
      })),
    };
  }

  function buildDraftForPersistence(): SaveableDraft {
    const draft = buildDraft();
    const seq = draftSeqUpdateForPersistence(seqState);
    if (seq === undefined) {
      const { seq: _invalidSequence, ...withoutSequence } = draft;
      return withoutSequence;
    }
    return { ...draft, seq };
  }

  function draftLabel(draft: DraftListItem): string {
    const number = draft.seq === null ? 'Unnumbered' : `#${draft.seq}-${draft.year}`;
    const lines = `${draft.lineCount} ${draft.lineCount === 1 ? 'row' : 'rows'}`;
    return `${number} · ${draft.issueDate || 'No invoice date'} · ${lines}`;
  }

  async function refreshDrafts() {
    savedDrafts = await listDrafts(await getDb());
  }

  function applyLoadedDraft(id: number, draft: DraftInvoice, def: ReturnType<typeof defaultInvoicePeriod>) {
    autosave?.dispose();
    invoiceId = id;
    issueDate = draft.issueDate || def.issueDate;
    periodStart = draft.periodStart || def.periodStart;
    periodEnd = draft.periodEnd || def.periodEnd;
    invoiceSeqText = draft.seq === null ? '' : String(draft.seq);
    takenSequences = [];
    takenSequencesYear = null;
    completed = draft.lines.filter((line) => line.type === 'completed').map(toEditorRow);
    noshow = draft.lines.filter((line) => line.type === 'noshow').map(toEditorRow);
    finalized = null;
    finalizeSaving = false;
    saveState = 'idle';
    lastSavedJson = JSON.stringify(buildDraftForPersistence());
    makeAutosave();
  }

  function sortInvoiceRows() {
    const sorted = sortInvoiceSections(completed, noshow);
    completed = sorted.completed;
    noshow = sorted.noshow;
  }

  function makeAutosave() {
    autosave?.dispose();
    autosave = createAutosaveController({
      read: buildDraftForPersistence,
      serialize: JSON.stringify,
      isSaved: (json) => json === lastSavedJson,
      markSaved: (json) => { lastSavedJson = json; },
      save: async (draft) => {
        if (invoiceId === null) throw new Error('No draft invoice is open.');
        await saveDraft(await getDb(), invoiceId, draft);
      },
      setState: (state) => { saveState = state; },
      onSaved: () => {
        savedAt = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
        leaveMessage = '';
        void refreshDrafts();
      },
    });
  }

  onMount(() => {
    let cancelled = false;

    async function initialize() {
      const [nextSettings, nextClients, nextLocations, nextApprovers] = await Promise.all([
        loadSettings(), loadClients(), loadLocations(), loadApprovers(),
      ]);
      if (cancelled) return;
      settings = nextSettings;
      clients = nextClients;
      locations = nextLocations;
      approvers = nextApprovers;

      const def = defaultInvoicePeriod();
      todayIso = def.issueDate;

      const db = await getDb();
      if (cancelled) return;
      const nextBilled = await loadBilledHistory(db);
      const id = await getOrCreateLatestDraft(db, def);
      const draft = await loadDraft(db, id);
      const nextSavedDrafts = await listDrafts(db);
      if (cancelled) return;
      billed = nextBilled;
      applyLoadedDraft(id, draft, def);
      savedDrafts = nextSavedDrafts;
      loaded = true;

      // Flush on window close (best-effort, silent — no "unsaved changes" prompt).
      try {
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        if (cancelled) return;
        const w = getCurrentWindow();
        const stopListening = await w.onCloseRequested(async (event) => {
          await handleAutosavingWindowCloseRequest(event, {
            autosave,
            canFlush: invoiceId !== null && !finalized,
            destroy: () => w.destroy(),
            exit: async (code) => {
              const { exit } = await import('@tauri-apps/plugin-process');
              await exit(code);
            },
          });
        });
        if (cancelled) stopListening();
        else unlisten = stopListening;
      } catch { /* not in Tauri */ }
    }

    void initialize();
    return () => {
      cancelled = true;
      unlisten?.();
      unlisten = null;
      autosave?.dispose();
      autosave = null;
    };
  });

  // Autosave stores every edit even while the invoice number is invalid (the last valid
  // number is kept), so the only thing that can hold a navigation is a failed save.
  guardDraftNavigation({
    autosave: () => autosave,
    isEditing: () => loaded && invoiceId !== null && !finalized,
    onBlocked: (message) => { leaveMessage = message; showDockMessage(); },
    onLeaving: (value) => { leaving = value; },
  });

  // Debounced autosave: persists 1.5s after a real change. Skips save-on-load and
  // no-op re-saves by comparing against the last persisted snapshot.
  $effect(() => {
    if (!loaded || invoiceId === null || finalized) return;
    const draft = buildDraftForPersistence();
    const json = JSON.stringify(draft);
    if (json === lastSavedJson) return;
    autosave?.notifyChanged();
  });

  const totals = $derived(
    settings ? computeTotals([...completed, ...noshow], settings.taxRateBp) : null,
  );

  let seqRefreshRequest = 0;
  // Not reactive: only the number refresh below reads and writes it.
  let autoSeq: AutoInvoiceSequence | null = null;
  const seqState = $derived(resolveInvoiceSequenceState({
    invoiceSeqText,
    invoiceYear: invoiceYear(),
    takenSequences,
    takenSequencesYear,
    earlierThrough,
  }));
  const seqValidation = $derived(seqState.message);
  const seqHelper = $derived(seqState.helperMessage);
  const seqNeedsAttention = $derived(seqState.status !== 'ready');
  const seqIsInvalid = $derived(seqState.status === 'invalid');
  const nextNumber = $derived(
    seqState.draftSeq === null ? '' : formatInvoiceNumber(seqState.draftSeq, invoiceYear()),
  );

  $effect(() => {
    const yr = invoiceYear();
    const currentInvoiceId = invoiceId;
    if (!loaded || !yr || finalized || currentInvoiceId === null) return;
    const requestId = ++seqRefreshRequest;
    let cancelled = false;
    getDb().then(async (db) => {
      const [next, taken, earlierCeiling] = await Promise.all([
        peekNextSeq(db, yr, currentInvoiceId),
        takenSeqs(db, yr, currentInvoiceId),
        earlierInvoiceCeiling(db, yr),
      ]);
      if (
        cancelled ||
        requestId !== seqRefreshRequest ||
        invoiceId !== currentInvoiceId ||
        invoiceYear() !== yr
      ) {
        return;
      }
      takenSequences = taken;
      earlierThrough = earlierCeiling;
      takenSequencesYear = yr;
      const filled = defaultInvoiceSequence({
        invoiceSeqText, invoiceId: currentInvoiceId, invoiceYear: yr, next, auto: autoSeq,
        earlierThrough: earlierCeiling,
      });
      autoSeq = filled.auto;
      if (filled.text !== invoiceSeqText) invoiceSeqText = filled.text;
    });
    return () => {
      cancelled = true;
    };
  });

  // Completed rows only: a no-show may repeat any VIN / inspection # (it gets rescheduled).
  const dups = $derived(findDuplicates([...completed, ...noshow]));
  const dupInspections = $derived(new Set(dups.inspectionNumbers));
  const dupVins = $derived(new Set(dups.vin8s));

  // --- Finalize ---
  let showConfirm = $state(false);
  let finalized = $state<FinalizedSnapshot | null>(null);
  let finalizeError = $state('');
  let finalizeSaving = $state(false);

  // --- Preview (read-only look at the invoice as it will print, before locking) ---
  let showPreview = $state(false);
  let previewSnap = $state<FinalizedSnapshot | null>(null);
  let previewDialog = $state<HTMLDivElement>();
  let previewClose = $state<HTMLButtonElement>();
  let previewTrigger: HTMLElement | null = null;
  async function openPreview(event?: MouseEvent) {
    const currentSettings = settings;
    const draftSeq = seqState.draftSeq;
    if (!currentSettings) return;
    if (seqState.status !== 'ready' || draftSeq === null) return;
    previewSnap = prepareInvoicePreview({
      sortRows: sortInvoiceRows,
      buildSnapshot: () => buildFinalizedSnapshot(buildDraft(), currentSettings, draftSeq),
    });
    // The button itself: clicked with the mouse, a button on a Mac does not take focus, so the
    // focused element would be the page and there would be nowhere to return focus to.
    previewTrigger = event?.currentTarget instanceof HTMLElement
      ? event.currentTarget
      : document.activeElement instanceof HTMLElement ? document.activeElement : null;
    showPreview = true;
    await tick();
    previewClose?.focus();
  }

  function closePreview() {
    showPreview = false;
    previewTrigger?.focus();
  }

  /** The preview covers the editor: Tab stays inside it, and Escape closes it (as the other previews do). */
  function onPreviewKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault();
      closePreview();
      return;
    }
    if (event.key !== 'Tab' || !previewDialog) return;
    const focusable = [...previewDialog.querySelectorAll<HTMLElement>('button:not([disabled]), [tabindex="0"]')];
    if (focusable.length === 0) return;
    // Wrap at either end, and pull focus back in if it sits on the dialog itself.
    const index = focusable.indexOf(document.activeElement as HTMLElement);
    if (event.shiftKey && index <= 0) {
      event.preventDefault();
      focusable[focusable.length - 1].focus();
    } else if (!event.shiftKey && (index === -1 || index === focusable.length - 1)) {
      event.preventDefault();
      focusable[0].focus();
    }
  }

  async function savePdfAgain() {
    if (finalized) showSaveToast(await saveInvoicePdf(finalized));
  }

  const allLines = $derived([...completed, ...noshow]);
  const finalizeBlockers = $derived(invoiceFinalizeBlockers(buildDraft(), billed));
  const issueDateBlocker = $derived(finalizeBlockers.find((blocker) => blocker.field === 'issueDate'));
  const blockedLineIndices = $derived(new Set(
    finalizeBlockers.flatMap((blocker) => blocker.lineIndex === null ? [] : [blocker.lineIndex]),
  ));
  const blockerCount = $derived(blockedLineIndices.size);
  const canFinalize = $derived(finalizeBlockers.length === 0 && seqState.status === 'ready');
  const blockerFocusIds: Partial<Record<InvoiceFinalizeField, (uid: number) => string>> = {
    inspectionNumber: (uid) => `inspection-number-${uid}`,
    client: (uid) => `client-${uid}`,
    location: (uid) => `location-${uid}`,
    date: (uid) => `inspection-date-${uid}`,
    vin8: (uid) => `vin8-${uid}`,
    mileageApprover: (uid) => `mileage-approver-${uid}`,
    mileageApprovalDate: (uid) => `mileage-approval-date-${uid}`,
  };

  async function jumpToBlocker() {
    const blocker = finalizeBlockers[0];
    if (!blocker) return;
    if (blocker.field === 'issueDate') {
      revealAndFocus(document.getElementById('invoice-date'));
      return;
    }
    if (blocker.lineIndex === null) return;
    const row = allLines[blocker.lineIndex];
    if (!row) return;
    if (blocker.field === 'mileageApprover' || blocker.field === 'mileageApprovalDate') {
      row.approvalCollapsed = false;
      await tick();
    }

    const targetId = blockerFocusIds[blocker.field]?.(row.uid);
    const target = targetId ? document.getElementById(targetId) : null;
    // The field itself, so it ends up clear of the totals bar; the row when the field is not there.
    revealAndFocus(target ?? document.getElementById(`row-${row.uid}`), target);
  }

  async function doFinalize() {
    finalizeError = '';
    if (finalizeSaving) return;
    if (invoiceId === null || seqState.status !== 'ready') return;
    finalizeSaving = true;
    try {
      await settleAutosaveBeforeManualSave(autosave, true);
      const db = await getDb();
      await saveDraftInDateOrder(db, invoiceId, buildDraft());
      finalized = await finalizeInvoice(db, invoiceId);
      showConfirm = false;
      showSaveToast(await saveInvoicePdf(finalized));
      void backupNow();
    } catch (e) {
      finalizeError = (e as Error).message;
      // Lock & Save rechecks the database; show any VIN / inspection # billed meanwhile.
      void refreshBilledHistory();
    } finally {
      finalizeSaving = false;
    }
  }

  async function refreshBilledHistory() {
    try {
      billed = await loadBilledHistory(await getDb());
    } catch {
      // Keep the last known history; Lock & Save checks the database again anyway.
    }
  }

  async function startNew() {
    const db = await getDb();
    const def = defaultInvoicePeriod();
    const id = await createDraft(db, def);
    const draft = await loadDraft(db, id);
    billed = await loadBilledHistory(db);
    todayIso = def.issueDate;
    loaded = false;
    applyLoadedDraft(id, draft, def);
    savedDrafts = await listDrafts(db);
    loaded = true;
  }

  const OPEN_DRAFT_NOT_SAVED =
    "Your latest changes couldn't be saved yet, so nothing was switched or discarded. Saving keeps retrying; try again once it says Saved.";

  /**
   * Stores the open draft before another draft replaces it. A failed save keeps it open
   * (with its background retry) instead of letting `applyLoadedDraft` drop the edits.
   */
  async function saveOpenDraftFirst(): Promise<boolean> {
    try {
      await flushPendingAutosave(autosave, loaded && invoiceId !== null && !finalized);
      return true;
    } catch {
      draftRecoveryError = OPEN_DRAFT_NOT_SAVED;
      return false;
    }
  }

  async function switchToDraft(nextId: number) {
    if (nextId === invoiceId || switchingDraft) return;
    switchingDraft = true;
    draftRecoveryError = '';
    try {
      if (!(await saveOpenDraftFirst())) return;
      const db = await getDb();
      const draft = await loadDraft(db, nextId);
      const def = defaultInvoicePeriod();
      loaded = false;
      applyLoadedDraft(nextId, draft, def);
      savedDrafts = await listDrafts(db);
      loaded = true;
    } catch (error) {
      draftRecoveryError = (error as Error).message;
      loaded = true;
    } finally {
      switchingDraft = false;
    }
  }

  async function discardSelectedDraft() {
    const target = draftToDiscard;
    if (!target || switchingDraft) return;
    switchingDraft = true;
    draftRecoveryError = '';
    try {
      if (!(await saveOpenDraftFirst())) return;
      const db = await getDb();
      const deletingCurrent = target.id === invoiceId;
      let replacement: { id: number; draft: DraftInvoice } | null = null;
      if (deletingCurrent) {
        const currentDrafts = await listDrafts(db);
        let nextId = currentDrafts.find((draft) => draft.id !== target.id)?.id ?? null;
        if (nextId === null) nextId = await createDraft(db, defaultInvoicePeriod());
        replacement = { id: nextId, draft: await loadDraft(db, nextId) };
      }
      await deleteDraft(db, target.id);
      if (replacement) {
        autosave?.dispose();
        loaded = false;
        applyLoadedDraft(replacement.id, replacement.draft, defaultInvoicePeriod());
        loaded = true;
      }
      savedDrafts = await listDrafts(db);
      draftToDiscard = null;
    } catch (error) {
      draftRecoveryError = (error as Error).message;
    } finally {
      switchingDraft = false;
    }
  }

  async function addClientRefresh(name: string): Promise<number> {
    const id = await addClientDb(name);
    clients = await loadClients();
    return id;
  }
  async function addLocationRefresh(name: string): Promise<number> {
    const id = await addLocationDb(name);
    locations = await loadLocations();
    return id;
  }
  async function addApprover(name: string): Promise<ComboboxAddNewResult> {
    const outcome = await addAndRefreshComboboxEntry({
      noun: 'approver',
      label: name,
      add: addApproverDb,
      refresh: loadApprovers,
    });
    if (outcome.entries) approvers = outcome.entries;
    return outcome.result;
  }
</script>

{#if !loaded || !settings}
  <p style="color:var(--text-secondary)">Loading…</p>
{:else if finalized}
  <div class="done">
    <StatusPill status="finalized" invoiceNumber={finalized.invoiceNumber} />
    <h1>Invoice #{finalized.invoiceNumber} saved</h1>
    <p class="done-total">Total <span class="tnum">{formatDollars(finalized.totals.totalCents)}</span></p>
    <p class="done-sub">This invoice is locked — it'll always reprint exactly as issued.</p>
    {#if finalizeError}<p class="err">{finalizeError}</p>{/if}
    <div class="done-actions">
      <BigButton onclick={startNew}>Start a new invoice</BigButton>
      <BigButton variant="secondary" onclick={savePdfAgain}>Save PDF again</BigButton>
    </div>
  </div>
{:else}
  <!-- Also inert while another draft is loading in, so nothing typed meanwhile is dropped. -->
  <div class="leave-lock" inert={leaving || switchingDraft}>
  {#if savedDrafts.length > 1}
    <section class="draft-recovery" aria-label="Saved invoice drafts">
      <div>
        <strong>{savedDrafts.length} saved invoice drafts found.</strong>
        <span>Your work is still stored. Choose which draft to continue.</span>
      </div>
      <label>
        <span>Editing</span>
        <select
          aria-label="Saved invoice draft"
          value={invoiceId ?? ''}
          disabled={switchingDraft}
          onchange={(event) => {
            const select = event.currentTarget as HTMLSelectElement;
            // A refused switch keeps the current draft open; show it as selected again and
            // give keyboard focus back (it fell to the page while the picker was disabled).
            void switchToDraft(Number(select.value)).finally(() => {
              select.value = String(invoiceId ?? '');
              if (select.isConnected && document.activeElement === document.body) select.focus();
            });
          }}
        >
          {#each savedDrafts as draft (draft.id)}
            <option value={draft.id}>{draftLabel(draft)}</option>
          {/each}
        </select>
      </label>
      <button
        type="button"
        class="discard-draft"
        disabled={switchingDraft}
        onclick={() => (draftToDiscard = savedDrafts.find((draft) => draft.id === invoiceId) ?? null)}
      >Discard this draft…</button>
    </section>
  {/if}
  {#if draftRecoveryError}<p class="err draft-recovery-error" role="alert">Couldn't manage saved drafts: {draftRecoveryError}</p>{/if}

  <div class="head">
    <h1>New Invoice</h1>
    <StatusPill status="draft" />
    <label class="invoice-number">
      <span>Invoice #</span>
      <input
        class:warn={seqIsInvalid}
        class="tnum"
        inputmode="numeric"
        bind:value={invoiceSeqText}
        aria-label="Invoice sequence number"
      />
      <span>- {invoiceYear()}</span>
    </label>
    {#if seqValidation}
      <span class="seq-msg warn-msg">{seqValidation}</span>
    {:else if seqHelper}
      <span class="seq-msg">{seqHelper}</span>
    {:else if nextNumber}
      <span class="seq-msg">Will be #{nextNumber}</span>
    {/if}
    <span class="spacer"></span>
    <SaveStatusChip state={saveState} {savedAt} />
  </div>

  <div class="period">
    <label>Billing period
      <span class="dates">
        <DatePicker bind:value={periodStart} ariaLabel="Billing period from" />
        <span>to</span>
        <DatePicker bind:value={periodEnd} ariaLabel="Billing period to" />
      </span>
    </label>
    <label>Invoice date
      <DatePicker
        bind:value={issueDate}
        fieldId="invoice-date"
        ariaLabel="Invoice date"
        required
        invalid={!!issueDateBlocker}
        errorId={issueDateBlocker ? 'invoice-date-error' : ''}
      />
      {#if issueDateBlocker}
        <span id="invoice-date-error" class="err">{issueDateBlocker.message}</span>
      {/if}
    </label>
  </div>

  {#if completed.length === 0 && noshow.length === 0}
    <p class="empty-hint">Add your inspections below. Tip: after filling a row, press <b>Enter</b> on the Fee to start the next one.</p>
  {/if}

  <div class="row-tools">
    <button
      type="button"
      class="sort-rows"
      disabled={completed.length < 2 && noshow.length < 2}
      onclick={sortInvoiceRows}
    >Sort rows by date, then inspection #</button>
  </div>

  <div class="sections">
    <InvoiceSection
      title="Completed Inspections · {formatDollars(settings.defaultCompletedFeeCents)} each"
      tone="completed" addLabel="Add inspection"
      bind:rows={completed} {clients} {locations} {approvers} {addApprover}
      addClient={addClientRefresh} addLocation={addLocationRefresh}
      defaultFeeCents={settings.defaultCompletedFeeCents} dateDefault={todayIso}
      {periodStart} {periodEnd} {dupInspections} {dupVins}
      billedVins={billed.vins} billedInspections={billed.inspections} />

    <InvoiceSection
      title="No-Shows · {formatDollars(settings.defaultNoshowFeeCents)} each"
      tone="noshow" addLabel="Add no-show"
      bind:rows={noshow} {clients} {locations} {approvers} {addApprover}
      addClient={addClientRefresh} addLocation={addLocationRefresh}
      defaultFeeCents={settings.defaultNoshowFeeCents} dateDefault={todayIso}
      {periodStart} {periodEnd} {dupInspections} {dupVins}
      billedVins={billed.vins} billedInspections={billed.inspections} />
  </div>

  {#if totals}
    <div class="dock" use:dock>
      {#if leaveMessage}<p class="leave-blocked" role="alert">{leaveMessage}</p>{/if}
      <div class="figs">
        <span class="fig"><span class="lbl">Completed</span> {completed.length} · <span class="lbl">No-shows</span> {noshow.length}</span>
        <span class="fig"><span class="lbl">Subtotal</span> <b class="tnum">{formatDollars(totals.subtotalCents)}</b></span>
        <span class="fig"><span class="lbl">HST {bpToPercentInput(settings.taxRateBp)}%</span> <b class="tnum">{formatDollars(totals.taxCents)}</b></span>
        <span class="dock-total"><span class="lbl">TOTAL</span> <b class="tnum">{formatDollars(totals.totalCents)}</b></span>
      </div>
      <div class="act">
        {#if allLines.length === 0}
          <span class="hint">Add at least one inspection to finish.</span>
        {:else if issueDateBlocker}
          <button type="button" class="hint hint-btn" onclick={jumpToBlocker}>Fix the invoice date to finish →</button>
        {:else if blockerCount > 0}
          <button type="button" class="hint hint-btn" onclick={jumpToBlocker}>Fix {blockerCount} {blockerCount === 1 ? 'row' : 'rows'} to finish →</button>
        {:else if seqValidation}
          <span class="hint">{seqState.status === 'checking' ? seqValidation : 'Fix the invoice number to finish.'}</span>
        {/if}
        <BigButton variant="secondary" onclick={openPreview} disabled={allLines.length === 0 || seqNeedsAttention}>Preview</BigButton>
        <BigButton onclick={() => (showConfirm = true)} disabled={!canFinalize}>Lock &amp; Save</BigButton>
      </div>
    </div>
    {#if finalizeError}<p class="err">Couldn't save: {finalizeError}</p>{/if}
  {/if}

  {#if showPreview && previewSnap}
    <div class="preview-overlay" role="dialog" aria-label="Invoice preview" aria-modal="true"
      tabindex="-1" bind:this={previewDialog} onkeydown={onPreviewKeydown}>
      <div class="preview-bar">
        <span class="preview-note">Preview — not locked yet. Rows are sorted by date, then inspection #. Close the preview to lock and save.</span>
        <button class="preview-close" bind:this={previewClose} onclick={closePreview}>Close preview</button>
      </div>
      <!-- A scrolling region must be reachable from the keyboard to be scrolled from it. -->
      <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
      <div class="preview-body" role="region" aria-label="Invoice preview page" tabindex="0">
        <InvoiceView snap={previewSnap} preview />
      </div>
    </div>
  {/if}

  {#if showConfirm && totals}
    <ConfirmDialog title="Lock &amp; Save this invoice?"
      confirmLabel={finalizeSaving ? 'Saving...' : 'Finalize & Save'}
      confirmDisabled={finalizeSaving}
      onConfirm={doFinalize} onCancel={() => (showConfirm = false)}>
      <p>{completed.length} completed + {noshow.length} no-shows = {allLines.length} lines</p>
      <p>Subtotal {formatDollars(totals.subtotalCents)} · HST {formatDollars(totals.taxCents)}</p>
      <p style="font-weight:700;font-size:var(--fs-lg)">Total {formatDollars(totals.totalCents)}</p>
      <p style="color:var(--text-secondary)">Rows will be sorted by date, then inspection #.</p>
      <p style="color:var(--text-secondary)">Once locked, this invoice can't be edited — you can duplicate it to start a new one.</p>
      {#if finalizeError}<p class="err">Couldn't save: {finalizeError}</p>{/if}
    </ConfirmDialog>
  {/if}

  {#if draftToDiscard}
    <ConfirmDialog
      title="Discard this saved draft?"
      confirmLabel="Discard draft"
      confirmVariant="destructive"
      confirmDisabled={switchingDraft}
      onConfirm={discardSelectedDraft}
      onCancel={() => (draftToDiscard = null)}
    >
      <p><b>{draftLabel(draftToDiscard)}</b> will be permanently deleted.</p>
      <p style="color:var(--text-secondary)">Finalized and cancelled invoices are not affected.</p>
    </ConfirmDialog>
  {/if}
  </div>
{/if}

<style>
  /* Inert while the next page or another draft loads; adds no box of its own. */
  .leave-lock { display: contents; }
  .draft-recovery { display: flex; align-items: center; gap: var(--sp-4); flex-wrap: wrap;
    margin-bottom: var(--sp-4); padding: var(--sp-3) var(--sp-4); border: 1px solid var(--amber-600);
    border-radius: var(--r-md); background: var(--amber-50); color: var(--text-secondary); }
  .draft-recovery > div { display: flex; flex-direction: column; gap: 2px; flex: 1 1 280px; }
  .draft-recovery strong { color: var(--text-primary); }
  .draft-recovery label { display: flex; align-items: center; gap: var(--sp-2); font-size: var(--fs-sm); font-weight: 600; }
  .draft-recovery select { min-height: var(--input-h); max-width: 360px; padding: 0 var(--sp-3); border: 1px solid var(--border-strong);
    border-radius: var(--r-sm); background: var(--bg-surface); color: var(--text-primary); }
  .discard-draft { min-height: var(--target); padding: 0 var(--sp-3); border: 1px solid var(--red-600);
    border-radius: var(--r-sm); background: var(--bg-surface); color: var(--red-600); font-weight: 600; cursor: pointer; }
  .discard-draft:disabled { cursor: default; opacity: .6; }
  .draft-recovery-error { margin-bottom: var(--sp-4); }
  .head { display: flex; align-items: center; gap: var(--sp-3) var(--sp-4); flex-wrap: wrap; margin-bottom: var(--sp-4); }
  .head .spacer { flex: 1; }
  .invoice-number { display: flex; align-items: center; gap: var(--sp-2); color: var(--text-secondary); font-size: var(--fs-sm); font-weight: 600; }
  .invoice-number input { width: 72px; height: var(--input-h); padding: 0 10px; border: 1px solid var(--border); border-radius: var(--r-sm); background: var(--bg-surface); color: var(--text-primary); font-size: var(--fs-base); }
  .invoice-number input.warn { border-color: var(--amber-600); border-left-width: 3px; }
  .seq-msg { color: var(--text-muted); font-size: var(--fs-sm); }
  .seq-msg.warn-msg { color: var(--amber-600); }
  h1 { font-size: var(--fs-xl); font-weight: 700; margin: 0; }
  .period { display: flex; gap: var(--sp-8); margin-bottom: var(--sp-6); flex-wrap: wrap; }
  .period label { display: flex; flex-direction: column; gap: var(--sp-2); font-size: var(--fs-sm); font-weight: 600; color: var(--text-secondary); }
  .period .dates { display: flex; align-items: center; gap: var(--sp-2); }
  .empty-hint { margin: 0 0 var(--sp-4); padding: var(--sp-3) var(--sp-4); background: var(--accent-tint);
    color: var(--text-secondary); border-radius: var(--r-md); font-size: var(--fs-sm); }
  .row-tools { display: flex; justify-content: flex-end; margin: 0 0 var(--sp-3); }
  .sort-rows { min-height: var(--target); padding: 0 var(--sp-4); border: 1px solid var(--border-strong);
    border-radius: var(--r-sm); background: var(--bg-surface); color: var(--accent-strong);
    font-size: var(--fs-sm); font-weight: 600; cursor: pointer; }
  .sort-rows:hover:not(:disabled) { background: var(--accent-tint); }
  .sort-rows:disabled { color: var(--text-muted); cursor: default; opacity: .65; }
  .sections { display: flex; flex-direction: column; gap: var(--sp-6); padding-bottom: 96px; }
  .dock { position: sticky; z-index: 40; bottom: calc(-1 * var(--sp-8)); margin: 0 calc(-1 * var(--sp-8)) calc(-1 * var(--sp-8));
    display: flex; align-items: center; gap: var(--sp-2) var(--sp-6); flex-wrap: wrap;
    padding: var(--sp-3) var(--sp-8); background: var(--bg-surface); border-top: 1px solid var(--border);
    box-shadow: 0 -4px 16px rgba(0,0,0,.08); }
  .leave-blocked { flex: 1 0 100%; margin: 0; color: var(--red-600); font-weight: 600; }
  .figs { display: contents; }
  .fig { color: var(--text-secondary); font-size: var(--fs-sm); }
  .fig .lbl, .dock-total .lbl { color: var(--text-muted); }
  .fig b { color: var(--text-primary); }
  .dock-total { font-size: var(--fs-xl); font-weight: 800; color: var(--accent-strong); }
  .act { display: flex; align-items: center; gap: var(--sp-3); flex-wrap: wrap; margin-left: auto; }
  .hint { margin: 0; font-size: var(--fs-sm); color: var(--text-muted); }
  .hint-btn { border: none; background: transparent; cursor: pointer; color: var(--amber-600); text-decoration: underline; }
  .hint-btn:hover { color: var(--text-primary); }
  .err { margin: 0; color: var(--red-600); }
  .done { max-width: 520px; margin: var(--sp-12) auto; display: flex; flex-direction: column; align-items: flex-start; gap: var(--sp-4);
    background: var(--bg-surface); border: 1px solid var(--border); border-radius: var(--r-lg); padding: var(--sp-8); box-shadow: var(--shadow-card); }
  .done h1 { font-size: var(--fs-xl); font-weight: 700; margin: 0; }
  .done-total { margin: 0; font-size: var(--fs-lg); }
  .done-total .tnum { font-weight: 700; color: var(--accent-strong); }
  .done-sub { margin: 0; color: var(--text-secondary); }
  .done-actions { display: flex; gap: var(--sp-3); flex-wrap: wrap; }

  .preview-overlay { position: fixed; inset: 0; z-index: 80; background: var(--bg-canvas); display: flex; flex-direction: column; }
  .preview-overlay:focus { outline: none; }
  .preview-bar { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-4);
    padding: var(--sp-3) var(--sp-4); border-bottom: 1px solid var(--border); background: var(--bg-surface); }
  .preview-note { color: var(--text-secondary); font-size: var(--fs-sm); }
  .preview-close { min-height: var(--target); padding: 0 var(--sp-4); border: 1px solid var(--border-strong);
    background: var(--bg-surface); color: var(--text-primary); border-radius: var(--r-sm); font-weight: 600; cursor: pointer; white-space: nowrap; }
  .preview-close:hover { background: var(--accent-tint); }
  .preview-body { flex: 1; min-height: 0; overflow: auto; padding: var(--sp-6); display: flex; justify-content: center; align-items: flex-start; }
</style>
