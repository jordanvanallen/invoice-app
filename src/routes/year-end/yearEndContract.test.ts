import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

const readSource = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');

describe('year-end report route', () => {
  const page = readSource('src/routes/year-end/+page.svelte');

  test('previews, prints, and saves one and the same report', () => {
    expect(page).toContain('const report = $derived(input ? buildYearEndReport(input, options) : null);');
    expect(page).toContain('<ReportPaper doc={report} bind:element={paper} />');
    // Print gets the element on screen and the model the PDF is built from: the same report either way.
    expect(page).toContain('element: paper,\n        report,\n        fileName: `Year-End-Report-${input.year}.pdf`,');
    expect(page).toContain('saveYearEndPdf(report, input.year)');
  });

  test('reads a calendar year fresh and ignores a slower earlier request', () => {
    expect(page).toContain('loadYearEndInput(db, target,');
    expect(page).toContain('listYearEndYears(db, currentYear)');
    expect(page).toContain('createLatestRequestGate');
    expect(page).toContain('if (!requests.isCurrent(requestId)) return;');
  });

  test('offers both presets and every optional part', () => {
    for (const text of [
      'Summary only', 'Full detail', 'List every invoice', 'Income by client',
      'List every expense', 'Kilometres driven', 'Download PDF', '{printButtonLabel(report)}</button>',
    ]) {
      expect(page).toContain(text);
    }
  });

  test('points at the fix when invoices are not recorded or expenses have no type', () => {
    expect(page).toContain('goto(`/history?earlier=${input?.year}`)');
    expect(page).toContain("goto('/expense-types/assign')");
    expect(page).toContain('formatInvoiceNumberList(missing)');
  });

  test('removes the print copy when the page goes away', () => {
    expect(page).toContain('clearPrintRoot()');
  });
});

describe('printing a report', () => {
  test('only the copy under <body> reaches paper, and it never shows on screen', () => {
    const css = readSource('src/app.css');
    const helper = readSource('src/lib/ui/printReport.ts');

    expect(css).toContain('.print-root { display: none; }');
    expect(css).toContain('body.has-print-root > :not(.print-root) { display: none !important; }');
    expect(css).toContain('body.has-print-root > .print-root { display: block; }');
    expect(helper).toContain("const ROOT_CLASS = 'print-root';");
    expect(helper).toContain("const BODY_CLASS = 'has-print-root';");
    expect(helper).toContain('element.cloneNode(true)');
    expect(helper).toContain("win.addEventListener('afterprint', () => clearPrintRoot(doc), { once: true });");
    // macOS routes window.print through a native call that needs this permission and can fail.
    expect(helper).toContain('await (win.print() as unknown);');
    expect(readSource('src-tauri/capabilities/default.json')).toContain('"core:webview:allow-print"');
  });
});

describe('earlier invoices and expense types in the history routes', () => {
  test('invoice history lists earlier invoices and counts them in year totals and the tax summary', () => {
    const history = readSource('src/routes/history/+page.svelte');

    expect(history).toContain('listEarlierInvoices(db)');
    expect(history).toContain('rollup: sumInvoiceHistory([...rows.earlier, ...rows.invoices])');
    expect(history).toContain('earlierInvoiceInRange(invoice, resolution.range)');
    expect(history).toContain('earlierInvoiceInRange(invoice, range)');
    expect(history).toContain('earlier: { count: earlierTotals.count, subtotalCents: earlierTotals.subtotalCents }');
    expect(history).toContain('<EarlierInvoicesCard');
    expect(history).toContain('Earlier · totals only');
    expect(history).toContain("$page.url.searchParams.get('earlier')");
  });

  test('the earlier invoices card saves through the repository and guards unsaved amounts', () => {
    const card = readSource('src/lib/components/EarlierInvoicesCard.svelte');

    expect(card).toContain('saveEarlierInvoices(await getDb(), year, checked.entries, taxRateBp, { retaxAll: retax })');
    expect(card).toContain('earlierGridEntries(year, rows, firstSeq)');
    expect(card).toContain('taxRateBp = settings.registered ? settings.taxRateBp : 0;');
    expect(card).toContain('beforeNavigate((navigation) => {');
    expect(card).toContain('navigation.cancel();');
    expect(card).toContain('disabled={!dirty || saving}');
  });

  test('"Saved" is put into a status region that is already on the page, so a screen reader speaks it', () => {
    const card = readSource('src/lib/components/EarlierInvoicesCard.svelte');

    const region = '<p class="said" role="status">{savedNote && !dirty ? savedNote : \'\'}</p>';
    expect(card).toContain(region);
    // Saving reloads the list, which takes the card's body away for a moment: the region has to
    // stand outside that, before the part that depends on how the load is going.
    expect(card.indexOf(region)).toBeGreaterThan(card.indexOf('</header>'));
    expect(card.indexOf(region)).toBeLessThan(card.indexOf("{#if loadState === 'loading'}"));
    // Not a region that arrives together with its text: VoiceOver tends to pass over those.
    expect(card).not.toMatch(/\{#if savedNote[^}]*\}<p[^>]*role="status"/);
    // Still shown beside the Save button.
    expect(card).toContain('{#if savedNote && !dirty}<p class="ok">{savedNote}</p>{/if}');
  });

  test('expense history breaks the selected range down and exports the level shown', () => {
    const page = readSource('src/routes/expense-history/+page.svelte');

    expect(page).toContain("buildExpenseBreakdown(rangeSummary.items, { untyped: 'No type yet' })");
    expect(page).toContain("let level = $state<ExpenseBreakdownLevel>('types');");
    // The PDF gets the level chosen when Export was clicked; the preview and printout the level on screen.
    expect(page).toContain('    const chosenLevel = level;\n    const [summary, settings] = await Promise.all([');
    expect(page).toContain('      level: chosenLevel,\n    }, fileName));');
    expect(page).toContain('        level,\n      })');
    expect(page).toContain('element: summaryPaper,\n        report: summaryDoc,\n        fileName: summaryFileName(current.range),');
    // Command-P prints only what is on screen: nothing while a search hides the breakdown.
    expect(page).toContain('if (!breakdownShown || !summaryPaper || !summaryDoc');
    expect(page).toContain('{:else if breakdownShown && breakdown}');
    // The printout and the exported PDF carry the same file name for the same range.
    expect(page).toContain('await saveExpenseRangeSummary(range, rangeLabel, summaryFileName(range));');
    expect(page).toContain('href="/expense-types/assign"');
  });

  test('the expense editor offers each row its own section’s types and can add one', () => {
    const page = readSource('src/routes/expenses/+page.svelte');

    expect(page).toContain('entries={expenseTypeChoices(expenseTypes, category, row.typeId)}');
    expect(page).toContain('onAddNew={(name) => addType(category, name)}');
    expect(page).toContain('bind:selectedId={row.typeId} bind:text={row.typeText}');
    expect(page).toContain('sections = expenseEditorSections(draft.items, expenseTypes);');
  });

  test('locked expenses get a type without touching their report', () => {
    const page = readSource('src/routes/expense-types/assign/+page.svelte');

    expect(page).toContain('assignExpenseItemType(await getDb(), item.itemId, typeId)');
    expect(page).toContain('if (item.sectionLocked && item.category !== category) return [];');
  });
});
