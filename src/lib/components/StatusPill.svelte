<script lang="ts">
  let { status, invoiceNumber = '' }:
    { status: 'draft' | 'finalized' | 'void'; invoiceNumber?: string } = $props();

  const text = $derived(
    status === 'draft' ? 'DRAFT — not sent yet, you can still edit'
    : status === 'finalized' ? `FINALIZED · Invoice #${invoiceNumber}`
    : `VOID #${invoiceNumber}`,
  );
</script>

<span class="pill {status}">{text}</span>

<style>
  /* Grows with the text size, and never shrinks to a column of single words: it keeps its own
     width and the row it sits in wraps instead. */
  .pill { display: inline-flex; align-items: center; flex: none; min-height: calc(36px * var(--fs-scale)); padding: var(--sp-1) var(--sp-4);
    border-radius: var(--r-full); font-size: var(--fs-sm); font-weight: 600; max-width: 100%; }
  .draft { background: var(--amber-50); color: var(--amber-600); }
  .finalized { background: var(--accent-tint); color: var(--accent-strong); }
  .void { background: var(--bg-sunken); color: var(--text-muted); }
</style>
