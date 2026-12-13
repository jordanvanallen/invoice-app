import { describe, expect, test } from 'vitest';
import { createSqlJsDb } from './sqljs-adapter';
import { runMigrations } from './migrate';
import { saveEarlierInvoices } from './earlier-invoice-repo';
import { createExpenseDraft, finalizeExpenseReport, saveExpenseDraft, voidExpenseReport } from './expense-repo';
import { listExpenseTypes } from './expense-type-repo';
import { createDraft, finalizeInvoice, saveDraft, voidInvoice } from './invoice-repo';
import { listYearEndYears, loadYearEndInput } from './year-end-repo';
import type { Db } from './db';
import { YEAR_END_FULL_DETAIL, buildYearEndReport, yearEndTotals } from '../report/yearEndReport';
import { assertReportDoc } from '../report/reportDoc';
import type { LineItem } from '../types';

async function freshDb() {
  const db = await createSqlJsDb();
  await runMigrations(db);
  await db.execute('UPDATE settings SET registered = 1, tax_rate_bp = 1300 WHERE id = 1');
  return db;
}

let identifier = 0;

function line(clientName: string, date: string, feeCents: number): LineItem {
  identifier += 1;
  return {
    type: 'completed', position: 0, inspectionNumber: `R-${identifier}`, clientId: null, clientName,
    locationId: null, location: 'Maplewood', date, vin8: `VIN${String(identifier).padStart(5, '0')}`,
    mileageCents: 0, mileageApproverId: null, mileageApproverName: '', mileageApprovalDate: '', feeCents,
  };
}

async function invoice(db: Db, issueDate: string, seq: number, lines: LineItem[]): Promise<number> {
  const header = { year: Number(issueDate.slice(0, 4)), issueDate, periodStart: issueDate, periodEnd: issueDate };
  const id = await createDraft(db, header);
  await saveDraft(db, id, { ...header, seq, lines: lines.map((entry, position) => ({ ...entry, position })) });
  await finalizeInvoice(db, id);
  return id;
}

async function expenseReport(db: Db, reportDate: string, seq: number, items: Array<{
  category: 'vehicle' | 'general'; description: string; amountCents: number; typeId?: number;
}>): Promise<number> {
  const header = { year: Number(reportDate.slice(0, 4)), reportDate, periodStart: reportDate, periodEnd: reportDate };
  const id = await createExpenseDraft(db, header);
  await saveExpenseDraft(db, id, {
    ...header, seq, items: items.map((entry, position) => ({ ...entry, position, date: reportDate })),
  });
  await finalizeExpenseReport(db, id);
  return id;
}

async function mileageReport(db: Db, reportDate: string, seq: number, totalKm: number, status = 'finalized') {
  await db.execute(
    `INSERT INTO mileage_reports (year, seq, status, report_date, total_km) VALUES (?, ?, ?, ?, ?)`,
    [Number(reportDate.slice(0, 4)), seq, status, reportDate, totalKm],
  );
}

const meta = { preparedOn: '2026-12-12', businessName: 'North Star Inspections' };

describe('year-end report data', () => {
  test('gathers one year of in-app invoices, earlier invoices, clients, expenses, and mileage', async () => {
    const db = await freshDb();
    const types = await listExpenseTypes(db);
    const tires = types.find((type) => type.name === 'Tires')!.id;

    await invoice(db, '2026-05-29', 4, [line('Northside Auto Auction', '2026-05-20', 3_800), line('Lakeview Motors', '2026-05-21', 3_800)]);
    await invoice(db, '2026-06-12', 5, [line('Northside Auto Auction', '2026-06-02', 3_800)]);
    // Not this year's income: another year, and a cancelled invoice.
    await invoice(db, '2025-11-03', 1, [line('Northside Auto Auction', '2025-11-01', 3_800)]);
    await voidInvoice(db, await invoice(db, '2026-07-01', 6, [line('Lakeview Motors', '2026-06-30', 3_800)]));
    await saveEarlierInvoices(db, 2026, [
      { seq: 1, issueDate: '2026-01-23', subtotalCents: 133_000 },
      { seq: 3, issueDate: '', subtotalCents: 50 },
    ], 1300);

    await expenseReport(db, '2026-07-15', 1, [
      { category: 'vehicle', description: 'Four winter tires', amountCents: 116_400, typeId: tires },
      { category: 'vehicle', description: 'Car wash', amountCents: 2_200 },
      { category: 'general', description: 'Printer ink', amountCents: 7_483 },
    ]);
    await expenseReport(db, '2025-12-30', 1, [{ category: 'general', description: 'Last year', amountCents: 999 }]);
    await voidExpenseReport(db, await expenseReport(db, '2026-08-15', 2, [
      { category: 'general', description: 'Cancelled', amountCents: 555 },
    ]));

    await mileageReport(db, '2026-06-30', 1, 1_200);
    await mileageReport(db, '2026-09-30', 2, 950);
    await mileageReport(db, '2026-10-31', 3, 400, 'void');
    await mileageReport(db, '2025-12-31', 1, 7_000);

    const input = await loadYearEndInput(db, 2026, meta);

    expect(input.invoices.map((entry) => `${entry.seq}:${entry.earlier}:${entry.subtotalCents}:${entry.taxCents}`)).toEqual([
      '1:true:133000:17290',
      '3:true:50:7',
      '4:false:7600:988',
      '5:false:3800:494',
    ]);
    // Number 2 is below the first in-app invoice (#4) and was never entered.
    expect(input.missingInvoiceSeqs).toEqual([2]);
    expect(input.clients).toEqual([
      { clientName: 'Northside Auto Auction', count: 2, subtotalCents: 7_600 },
      { clientName: 'Lakeview Motors', count: 1, subtotalCents: 3_800 },
    ]);
    expect(input.expenseReportCount).toBe(1);
    expect(input.expenses.sections.map((section) => `${section.key}:${section.totalCents}`))
      .toEqual(['vehicle:118600', 'general:7483']);
    expect(input.expenses.sections[0].groups.map((group) => `${group.label}:${group.totalCents}`))
      .toEqual(['Tires:116400', 'Other:2200']);
    expect(input.mileage).toEqual({ reportCount: 2, totalKm: 2_150 });

    const totals = yearEndTotals(input);
    expect(totals).toMatchObject({
      invoiceCount: 4,
      earlierCount: 2,
      incomeBeforeTaxCents: 144_450,
      taxCents: 18_779,
      billedCents: 163_229,
      expenseCents: 126_083,
      incomeLessExpensesCents: 18_367,
    });
    // Clients plus earlier invoices account for every cent of income before tax.
    expect(input.clients.reduce((sum, client) => sum + client.subtotalCents, 0) + totals.earlierIncomeBeforeTaxCents)
      .toBe(totals.incomeBeforeTaxCents);
    expect(() => assertReportDoc(buildYearEndReport(input, YEAR_END_FULL_DETAIL))).not.toThrow();
  });

  test('a year with nothing recorded loads as zeros', async () => {
    const input = await loadYearEndInput(await freshDb(), 2030, meta);

    expect(input).toMatchObject({
      year: 2030, invoices: [], missingInvoiceSeqs: [], clients: [], expenseReportCount: 0,
      mileage: { reportCount: 0, totalKm: 0 },
    });
    expect(input.expenses.totalCents).toBe(0);
  });

  test('offers every year that has something to report, plus the current year, newest first', async () => {
    const db = await freshDb();
    expect(await listYearEndYears(db, 2026)).toEqual([2026]);

    await invoice(db, '2024-03-01', 1, [line('A Co', '2024-02-28', 3_800)]);
    await saveEarlierInvoices(db, 2023, [{ seq: 1, issueDate: '', subtotalCents: 100 }], 1300);
    await expenseReport(db, '2025-05-05', 1, [{ category: 'general', description: 'Ink', amountCents: 500 }]);
    await mileageReport(db, '2022-06-30', 1, 10);
    await mileageReport(db, '2021-06-30', 1, 10, 'draft');

    expect(await listYearEndYears(db, 2026)).toEqual([2026, 2025, 2024, 2023, 2022]);
  });
});
