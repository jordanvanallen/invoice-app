<script lang="ts">
  let { status, invoiceNumber = '' }:
    { status: 'draft' | 'preview' | 'finalized' | 'void'; invoiceNumber?: string } = $props();

  // The number is kept in one piece: "#90-2026" otherwise breaks after its hyphen.
  const lead = $derived(
    status === 'draft' ? 'DRAFT — not sent yet, you can still edit'
    : status === 'finalized' ? 'FINALIZED · Invoice'
    // Before locking: the sheet shows what the invoice will be, and must not say it already is.
    : status === 'preview' ? 'PREVIEW · Invoice'
    : 'VOID',
  );
</script>

<span class="pill {status}"><span>{lead}{#if status !== 'draft'}{' '}<span class="nw">#{invoiceNumber}</span>{/if}</span></span>

<style>
  /* Grows with the text size, and never shrinks to a column of single words: it keeps its own
     width and the row it sits in wraps instead. */
  .pill { display: inline-flex; align-items: center; flex: none; min-height: calc(36px * var(--fs-scale)); padding: var(--sp-1) var(--sp-4);
    border-radius: var(--r-full); font-size: var(--fs-sm); font-weight: 600; max-width: 100%; }
  .draft, .preview { background: var(--amber-50); color: var(--amber-600); }
  .finalized { background: var(--accent-tint); color: var(--accent-strong); }
  .void { background: var(--bg-sunken); color: var(--text-muted); }
</style>
