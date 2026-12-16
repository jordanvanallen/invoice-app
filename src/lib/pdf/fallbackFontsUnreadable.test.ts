import { describe, expect, test, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { ReportDoc } from '../report/reportDoc';

/**
 * PDFs with Chinese text and emoji when the fonts for them cannot be read
 * from the app's resources. (In a file of its own: once read, a font is kept.)
 */
const fonts = vi.hoisted(() => ({ readable: false }));
vi.mock('@tauri-apps/plugin-fs', () => ({
  readFile: async (path: string) => {
    if (!fonts.readable) throw new Error('not allowed');
    return new Uint8Array(readFileSync(join('src-tauri/resources/fonts', basename(path))));
  },
}));

function fontsIn(bytes: Uint8Array): string[] {
  const source = new TextDecoder('latin1').decode(bytes);
  return [...new Set([...source.matchAll(/\/BaseFont \/[A-Z]+\+([A-Za-z-]+)/g)].map((match) => match[1]))].sort();
}

const report: ReportDoc = {
  byline: '北京汽车检测有限公司',
  rangeLabel: 'Calendar year 2026',
  pages: [{ title: 'Expenses', blocks: [{ type: 'note', text: '東京 👍' }] }],
};

describe('when the fonts cannot be read', () => {
  test('a downloaded PDF is still made, in the main font alone', async () => {
    const { reportPdfBytes } = await import('./generate');
    const bytes = await reportPdfBytes(report);
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe('%PDF');
    expect(fontsIn(bytes)).toEqual(['Roboto-Medium', 'Roboto-Regular']);
  });

  test('a PDF asked for with every character is refused, so Print can use the app\'s own print', async () => {
    const { reportPdfBytes } = await import('./generate');
    await expect(reportPdfBytes(report, true)).rejects.toThrow();
  });

  test('the next PDF tries again, and has them once they can be read', async () => {
    fonts.readable = true;
    const { reportPdfBytes } = await import('./generate');
    expect(fontsIn(await reportPdfBytes(report, true))).toEqual(expect.arrayContaining(['NotoEmoji-Regular', 'NotoSansCJKsc-Regular']));
  });
});
