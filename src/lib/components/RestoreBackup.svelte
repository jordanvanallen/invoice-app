<script lang="ts">
  import { tick } from 'svelte';
  import {
    pickBackupFile, validateBackupFile, commitRestore, SafetyCopyError, RestoreWaitingError, type CheckedBackup,
  } from '$lib/stores/restore';
  import type { BackupSummary } from '$lib/db/restore';
  import { anythingUnlocked, unlockedExpensesText, unlockedInvoiceText, unlockedTripsText } from '$lib/unlocked';
  import { errorMessage } from '$lib/ui/errorMessage';

  type Step = 'idle' | 'checking' | 'review' | 'no-copy' | 'error' | 'applying' | 'waiting';
  let step = $state<Step>('idle');
  let errorMsg = $state('');
  let summary = $state<BackupSummary | null>(null);
  let reviewPanel = $state<HTMLElement>();
  /** The backup that was checked and is on screen for review. Restoring uses exactly this. */
  let checked = $state.raw<CheckedBackup | null>(null);
  let ack = $state(false);
  let typed = $state('');

  const canApply = $derived(checked !== null && ack && typed.trim().toUpperCase() === 'RESTORE');

  function reset() {
    step = 'idle'; errorMsg = ''; summary = null; checked = null; ack = false; typed = '';
  }

  async function start() {
    errorMsg = '';
    const path = await pickBackupFile();
    if (!path) return;
    step = 'checking';
    try {
      const { check, backup } = await validateBackupFile(path);
      if (!check.ok || !backup) {
        errorMsg = check.reason ?? 'This file could not be used as a backup.';
        step = 'error';
        return;
      }
      summary = check.summary ?? null;
      checked = backup;
      ack = false; typed = '';
      step = 'review';
      // The review appears below the button that was clicked: bring it into view, so what the
      // backup holds is read before anything is confirmed.
      await tick();
      reviewPanel?.scrollIntoView({ block: 'start' });
    } catch (e) {
      errorMsg = errorMessage(e);
      step = 'error';
    }
  }

  async function apply(withoutSafetyCopy = false) {
    if (!canApply || !checked) return;
    step = 'applying';
    try {
      await commitRestore(checked, { withoutSafetyCopy }); // relaunches the app on success
    } catch (e) {
      errorMsg = errorMessage(e);
      // Nothing has been replaced. Without the safety copy, restoring is the
      // person's call, so ask instead of going ahead or giving up.
      step = e instanceof SafetyCopyError ? 'no-copy' : e instanceof RestoreWaitingError ? 'waiting' : 'error';
    }
  }
</script>

<div class="restore">
  <p class="lead">Restoring replaces <b>all current data</b> with a backup. Use this after a reinstall or a computer change.</p>

  {#if step === 'idle' || step === 'error'}
    <div class="seg">
      <button class="danger" onclick={start}>Restore from a backup…</button>
    </div>
    {#if step === 'error'}<p class="err">⚠ {errorMsg}</p>{/if}

  {:else if step === 'checking'}
    <p class="muted">Checking the backup file…</p>

  {:else if step === 'review' && summary}
    <div class="panel" bind:this={reviewPanel}>
      <h3>Review this backup before restoring</h3>
      <ul class="facts">
        <li><span>Business</span><b>{summary.businessName}</b></li>
        <li><span>Finalized invoices</span><b>{summary.invoiceCount}</b></li>
        <li><span>Latest invoice</span><b>{summary.latestInvoiceDate ?? '—'}</b></li>
        {#if summary.unlocked}<li><span>Invoice rows not locked yet</span><b>{unlockedInvoiceText(summary.unlocked)}</b></li>{/if}
        <li><span>Finalized expense reports</span><b>{summary.expenseReportCount}</b></li>
        <li><span>Latest expense report</span><b>{summary.latestExpenseReportDate ?? '—'}</b></li>
        {#if summary.unlocked}<li><span>Expenses not locked yet</span><b>{unlockedExpensesText(summary.unlocked)}</b></li>{/if}
        <li><span>Finalized mileage reports</span><b>{summary.mileageReportCount}</b></li>
        <li><span>Latest mileage report</span><b>{summary.latestMileageReportDate ?? '—'}</b></li>
        {#if summary.unlocked}<li><span>Trips not locked yet</span><b>{unlockedTripsText(summary.unlocked)}</b></li>{/if}
      </ul>
      {#if summary.unlocked && anythingUnlocked(summary.unlocked)}
        <p class="muted">“Not locked yet” is what has been typed into the invoice or report that was still open and never locked. It is in this backup and comes back with it, on the New Invoice, New Expense Report and New Mileage Report pages.</p>
      {/if}
      <p class="warn">This will <b>replace everything currently in the app</b> and can't be undone. Your current data is saved first, just in case, as a file named <b>invoice-before-restore</b> with today's date and the time, in your backups folder.</p>

      <label class="check">
        <input type="checkbox" bind:checked={ack} />
        I understand my current data will be replaced.
      </label>

      <label class="type">
        Type <b>RESTORE</b> to confirm:
        <input type="text" bind:value={typed} placeholder="RESTORE" autocomplete="off" spellcheck="false" />
      </label>

      <div class="seg">
        <button onclick={reset}>Cancel</button>
        <button class="danger" disabled={!canApply} onclick={() => apply()}>Restore and restart</button>
      </div>
    </div>

  {:else if step === 'no-copy'}
    <div class="panel" role="alert">
      <h3>Your current data could not be copied first</h3>
      <p class="err">⚠ The app could not save a copy of your current data to your backups folder: {errorMsg}</p>
      <p class="warn">Nothing has been replaced. If you restore now, the data currently in the app is gone for good. To keep a copy, cancel, check that your backups folder exists and can be written to, and try again.</p>
      <div class="seg">
        <button onclick={reset}>Cancel</button>
        <button class="danger" onclick={() => apply(true)}>Restore without a copy</button>
      </div>
    </div>

  {:else if step === 'waiting'}
    <!-- No way back from here: the backup is staged and could not be withdrawn. -->
    <div class="panel" role="alert">
      <h3>Close the app and open it again to finish the restore</h3>
      <p class="err">⚠ The app could not restart itself: {errorMsg}</p>
      <p class="warn">Your backup is ready and will replace the data in the app the next time it starts. <b>Close the app now and open it again.</b> Anything you enter before then will be replaced by the backup.</p>
    </div>

  {:else if step === 'applying'}
    <p class="muted">Restoring and restarting the app…</p>
  {/if}
</div>

<style>
  .restore { display: flex; flex-direction: column; gap: var(--sp-3); }
  .lead { margin: 0; color: var(--text-secondary); font-size: var(--fs-sm); }
  .seg { display: inline-flex; gap: var(--sp-2); flex-wrap: wrap; }
  .muted { color: var(--text-secondary); margin: 0; }
  .err { color: var(--red-600); margin: 0; }
  button { min-height: var(--target); padding: 0 var(--sp-4); font-size: var(--fs-base); font-weight: 600;
    border: 1px solid var(--border-strong); background: var(--bg-surface); color: var(--text-primary);
    border-radius: var(--r-sm); cursor: pointer; }
  button:hover { background: var(--accent-tint); }
  button.danger { border-color: var(--red-600); color: var(--red-600); }
  button.danger:hover:not(:disabled) { background: var(--red-600); color: #fff; }
  button:disabled { opacity: 0.5; cursor: not-allowed; }
  .panel { display: flex; flex-direction: column; gap: var(--sp-4);
    border: 1px solid var(--red-600); border-radius: var(--r-md); padding: var(--sp-4); background: var(--bg-surface); scroll-margin-top: var(--sp-4); }
  h3 { margin: 0; font-size: var(--fs-base); font-weight: 700; }
  .facts { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--sp-2); }
  .facts li { display: flex; justify-content: space-between; gap: var(--sp-4); border-bottom: 1px solid var(--border); padding-bottom: var(--sp-2); }
  .facts span { color: var(--text-secondary); }
  .warn { margin: 0; color: var(--amber-600); font-size: var(--fs-sm); }
  .check, .type { display: flex; align-items: center; gap: var(--sp-2); font-size: var(--fs-base); }
  .type { flex-wrap: wrap; }
  .type input { min-height: var(--target); padding: 0 var(--sp-3); border: 1px solid var(--border-strong);
    border-radius: var(--r-sm); background: var(--bg-surface); color: var(--text-primary); font-size: var(--fs-base); }
  .check input { width: 20px; height: 20px; }
</style>
