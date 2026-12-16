import { describe, expect, test } from 'vitest';
import { breakablePieces, withBreakableText } from './breakableText';
import { wholeCharacters } from './breakableText';

/** All the text a pdfmake node prints, in order. */
function printed(node: unknown): string {
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(printed).join('');
  if (node && typeof node === 'object' && 'text' in node) return printed((node as { text: unknown }).text);
  return '';
}

describe('long runs of text', () => {
  test('ordinary text stays in one piece', () => {
    expect(breakablePieces('Four winter tires, 225/65R17')).toEqual(['Four winter tires, 225/65R17']);
    expect(breakablePieces('Windshield-replacement')).toEqual(['Windshield-replacement']);
    expect(breakablePieces('')).toEqual(['']);
  });

  test('a run with no spaces is cut into short pieces, with nothing added or lost', () => {
    const reference = `REF${'A1B2C3D4E5'.repeat(8)}`;
    const pieces = breakablePieces(`Parts ${reference} paid in full`);
    expect(pieces.join('')).toBe(`Parts ${reference} paid in full`);
    expect(pieces[0]).toBe('Parts ');
    expect(pieces.at(-1)).toBe(' paid in full');
    expect(Math.max(...pieces.slice(1, -1).map((piece) => piece.length))).toBe(12);
    // No invisible characters: Preview copies a zero-width space out as a real one.
    expect(pieces.join('')).not.toMatch(/[\u200b\u00ad\u2060]/);
  });

  test('characters outside the basic plane are never cut in half', () => {
    const pieces = breakablePieces('🚗'.repeat(40));
    expect(pieces.join('')).toBe('🚗'.repeat(40));
    for (const piece of pieces) expect(piece).toMatch(/^(?:🚗)+$/u);
  });

  test('several long runs in one text are each cut', () => {
    const text = `${'A'.repeat(30)} and ${'B'.repeat(30)}`;
    const pieces = breakablePieces(text);
    expect(pieces.join('')).toBe(text);
    expect(pieces).toContain(' and ');
    expect(Math.max(...pieces.map((piece) => piece.length))).toBeLessThanOrEqual(12);
  });
});

describe('a document whose text can all wrap', () => {
  const long = 'L'.repeat(60);

  test('every piece of printed text is covered, wherever pdfmake accepts it', () => {
    const original = {
      content: [
        long,
        { text: long },
        { text: [long, { text: long, bold: true }] },
        { stack: [long] },
        { columns: [long, { text: long }] },
        { ul: [long] },
        { table: { widths: ['*', 'auto'], body: [[long, { text: long }]] } },
      ],
    };
    const doc = withBreakableText(original);
    expect(JSON.stringify(doc)).not.toMatch(/L{13}/);
    // The same words in the same places.
    expect(printed(doc.content[0])).toBe(long);
    expect(printed(doc.content[2])).toBe(long + long);
    expect((doc.content[2] as { text: Array<{ bold?: boolean }> }).text[1].bold).toBe(true);
  });

  test('nothing that is not printed text is touched, and the original is not changed', () => {
    const footer = () => ({ text: 'Page 1 of 1' });
    const layout = { hLineWidth: () => 1 };
    const original = {
      pageSize: 'LETTER',
      styles: { ['s'.repeat(30)]: { font: 'F'.repeat(30) } },
      footer,
      content: [{ text: long, style: 's'.repeat(30), alignment: 'right', margin: [0, 2, 0, 12] }, { text: 'short' }, { table: { body: [['a']] }, layout }],
    };
    const doc = withBreakableText(original);
    expect(doc.footer()).toEqual({ text: 'Page 1 of 1' });
    expect((doc.content[2] as { layout: typeof layout }).layout.hLineWidth).toBe(layout.hLineWidth);
    expect(doc.pageSize).toBe('LETTER');
    expect(doc.styles).toEqual(original.styles);
    expect(doc.content[0].style).toBe('s'.repeat(30));
    expect(doc.content[0].margin).toEqual([0, 2, 0, 12]);
    expect(doc.content[1]).toEqual({ text: 'short' });
    expect(original.content[0].text).toBe(long);
  });
});

describe('a page footer or header written as a function', () => {
  test('has its text made able to wrap each time it is made, page number and all', () => {
    const reference = 'R'.repeat(40);
    const doc = withBreakableText({
      content: [],
      footer: (page: number, pages: number) => ({ columns: [{ text: `Report ${reference}` }, { text: `Page ${page} of ${pages}` }] }),
      header: () => reference,
    });
    const footer = doc.footer(2, 3) as { columns: Array<{ text: string | string[] }> };
    expect(Array.isArray(footer.columns[0].text)).toBe(true);
    expect((footer.columns[0].text as string[]).join('')).toBe(`Report ${reference}`);
    expect(footer.columns[1].text).toBe('Page 2 of 3');
    expect(printed(doc.header())).toBe(reference);
  });
});

describe('whole characters', () => {
  test('keep a letter with its accents and an emoji in one piece', () => {
    expect(wholeCharacters('ae\u0301z')).toEqual(['a', 'e\u0301', 'z']);
    expect(wholeCharacters('a\u{1F697}b')).toEqual(['a', '\u{1F697}', 'b']);
    expect(wholeCharacters('')).toEqual([]);
  });

  test('a long run is never cut between a letter and its accent', () => {
    const run = `${'A'.repeat(11)}e\u0301${'B'.repeat(20)}`;
    const pieces = breakablePieces(run);
    expect(pieces.join('')).toBe(run);
    expect(pieces.some((piece) => piece.startsWith('\u0301'))).toBe(false);
  });
});
