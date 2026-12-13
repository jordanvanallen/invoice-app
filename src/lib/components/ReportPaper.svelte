<script lang="ts">
  import type { ReportDoc, ReportRow, ReportTable } from '$lib/report/reportDoc';

  /**
   * On-screen (and printed) rendering of a report. The PDF is built from the
   * same `ReportDoc`, so the two always show the same lines and figures.
   */
  let { doc, element = $bindable() }: { doc: ReportDoc; element?: HTMLElement } = $props();

  /**
   * Per cell: whether it is right-aligned (following its column unless the cell
   * says so) and whether it must stay on one line, which every cell in a
   * content-width column does so that dates and numbers never wrap.
   */
  function cellLayout(table: ReportTable, reportRow: ReportRow): Array<{ right: boolean; nowrap: boolean }> {
    let column = 0;
    return reportRow.cells.map((entry) => {
      const span = entry.colSpan ?? 1;
      const own = table.columns[column];
      column += span;
      return {
        right: (entry.align ?? own?.align) === 'right',
        nowrap: span === 1 && own !== undefined && own.width !== 'fill',
      };
    });
  }
</script>

<div class="report-paper tnum" bind:this={element}>
  {#each doc.pages as page, pageIndex (pageIndex)}
    <section class="sheet" aria-label={page.title}>
      <h2 class="title">{page.title}</h2>
      <p class="byline">{doc.byline}</p>
      <p class="range">{doc.rangeLabel}</p>
      {#each page.blocks as block}
        {#if block.type === 'heading'}
          <h3>{block.text}</h3>
        {:else if block.type === 'note'}
          <p class="note">{block.text}</p>
        {:else}
          <div class="table" class:boxed={block.boxed}>
            <table>
              <colgroup>
                {#each block.columns as column}
                  <col class={column.width === 'fill' ? 'fill' : 'fit'} />
                {/each}
              </colgroup>
              {#if block.showHeader}
                <thead>
                  <tr>
                    {#each block.columns as column}
                      <th class:right={column.align === 'right'}>{column.header}</th>
                    {/each}
                  </tr>
                </thead>
              {/if}
              <tbody>
                {#each block.rows as reportRow}
                  {@const layout = cellLayout(block, reportRow)}
                  <tr class={reportRow.kind}>
                    {#each reportRow.cells as entry, index}
                      <td colspan={entry.colSpan ?? 1} class:right={layout[index].right}
                        class:nowrap={layout[index].nowrap}>{entry.text}</td>
                    {/each}
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/if}
      {/each}
      <p class="page-number">Part {pageIndex + 1} of {doc.pages.length}</p>
    </section>
  {/each}
</div>

<style>
  /* Paper is always white with dark ink, in light and dark theme alike, because it shows what prints. */
  .report-paper { display: flex; flex-direction: column; gap: var(--sp-6); color: #1C2826; font-size: 15px; line-height: 1.4; }
  .sheet { width: 100%; max-width: 860px; margin: 0 auto; padding: 44px 48px 36px; background: #fff; border: 1px solid #DCDAD4; box-shadow: 0 2px 10px rgba(0, 0, 0, .14); }
  .title { margin: 0; color: #0E7C7B; font-size: 30px; font-weight: 700; line-height: 1.15; }
  .byline { margin: 2px 0 0; color: #5A6663; }
  .range { margin: 2px 0 14px; color: #5A6663; font-size: 13px; }
  h3 { margin: 22px 0 4px; color: #0E7C7B; font-size: 17px; font-weight: 700; }
  .note { margin: 8px 0 0; color: #5A6663; font-size: 13px; }
  table { width: 100%; border-collapse: collapse; }
  col.fit { width: 1%; }
  th, td { padding: 5px 6px; border-bottom: 1px solid #DCDAD4; text-align: left; vertical-align: top; }
  th { border-bottom-color: #1C2826; color: #0E7C7B; font-size: 12px; font-weight: 700; white-space: nowrap; }
  td.right, th.right { text-align: right; white-space: nowrap; }
  td.nowrap { white-space: nowrap; }
  /* A long run with no spaces (a reference number, a web address) wraps inside its own cell. Without
     this it ran over the report number and amount beside it, on screen and on the printed page. */
  td { overflow-wrap: anywhere; word-break: break-word; }
  /* Headings get the same gap as the cells under them, so a right-aligned heading ends where its
     figures end. (With the gap on cells only, "Before tax" and "HST" sat 10px right of their values.) */
  td:not(:last-child), th:not(:last-child) { padding-right: 16px; }
  tr.group td { background: #F1EFEA; font-weight: 700; }
  tr.indent td:first-child { padding-left: 24px; }
  tr.subtotal td { border-bottom-color: #1C2826; font-weight: 700; }
  tr.total td { font-weight: 700; }
  .boxed { margin-top: 22px; padding: 6px 8px; border: 2px solid #0E7C7B; }
  .boxed td { border-bottom: 0; }
  .boxed tr.total td { padding-top: 8px; border-top: 1px solid #0E7C7B; color: #0E7C7B; font-size: 18px; }
  .page-number { margin: 18px 0 0; color: #8A938F; font-size: 12px; text-align: right; }
  @media (max-width: 700px) {
    .sheet { padding: 24px 18px; }
  }
  @media print {
    .report-paper { display: block; font-size: 11pt; }
    .sheet { max-width: none; margin: 0; padding: 0; border: 0; box-shadow: none; break-after: page; }
    .sheet:last-child { break-after: auto; }
    .title { font-size: 22pt; }
    h3 { font-size: 13pt; break-after: avoid; }
    tr { break-inside: avoid; }
    thead { display: table-header-group; }
    tr.group td { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .page-number { display: none; }
  }
</style>
