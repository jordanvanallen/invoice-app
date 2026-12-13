import { describe, expect, test } from 'vitest';
import { breakLongRuns, withBreakableText } from './breakableText';

const ZWSP = '​';

describe('long runs of text', () => {
  test('ordinary words are left alone', () => {
    expect(breakLongRuns('Four winter tires, 225/65R17')).toBe('Four winter tires, 225/65R17');
    expect(breakLongRuns('Windshield-replacement')).toBe('Windshield-replacement');
  });

  test('a run with no spaces gets places to break, and nothing visible changes', () => {
    const reference = `REF${'A1B2C3D4E5'.repeat(8)}`;
    const breakable = breakLongRuns(`Parts ${reference} paid`);
    expect(breakable.replaceAll(ZWSP, '')).toBe(`Parts ${reference} paid`);
    const longestPiece = Math.max(...breakable.split(/[ ​]/).map((piece) => [...piece].length));
    expect(longestPiece).toBeLessThanOrEqual(24);
  });

  test('characters outside the basic plane are never cut in half', () => {
    expect(breakLongRuns('🚗'.repeat(40)).replaceAll(ZWSP, '')).toBe('🚗'.repeat(40));
  });

  test('doing it twice changes nothing more', () => {
    const once = breakLongRuns('X'.repeat(100));
    expect(breakLongRuns(once)).toBe(once);
  });
});

describe('a document whose text can all wrap', () => {
  const long = 'L'.repeat(60);

  test('every piece of printed text is covered, wherever pdfmake accepts it', () => {
    const doc = withBreakableText({
      content: [
        long,
        { text: long },
        { text: [long, { text: long, bold: true }] },
        { stack: [long] },
        { columns: [long, { text: long }] },
        { ul: [long] },
        { table: { widths: ['*', 'auto'], body: [[long, { text: long }]] } },
      ],
    });
    expect(JSON.stringify(doc)).not.toMatch(/L{25}/);
  });

  test('nothing that is not printed text is touched, and the original is not changed', () => {
    const footer = () => ({ text: 'Page 1 of 1' });
    const original = {
      pageSize: 'LETTER',
      styles: { ['s'.repeat(30)]: { font: 'F'.repeat(30) } },
      footer,
      content: [{ text: long, style: 's'.repeat(30), alignment: 'right', margin: [0, 2, 0, 12] }],
    };
    const doc = withBreakableText(original);
    expect(doc.footer).toBe(footer);
    expect(doc.pageSize).toBe('LETTER');
    expect(doc.styles).toEqual(original.styles);
    expect(doc.content[0].style).toBe('s'.repeat(30));
    expect(doc.content[0].margin).toEqual([0, 2, 0, 12]);
    expect(original.content[0].text).toBe(long);
  });
});
