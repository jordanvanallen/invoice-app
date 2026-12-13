import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { isWebKitEngine } from './printReport';

describe('isWebKitEngine', () => {
  test('the Mac and Linux webviews are WebKit', () => {
    expect(isWebKitEngine('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)')).toBe(true);
    expect(isWebKitEngine('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15')).toBe(true);
  });

  test('the Windows webview and other browsers are not', () => {
    expect(isWebKitEngine('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0')).toBe(false);
    expect(isWebKitEngine('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36')).toBe(false);
    expect(isWebKitEngine('Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0')).toBe(false);
  });
});

describe('printing whole rows in WebKit', () => {
  // The layout itself was checked by printing a long report to PDF through WebKit
  // and through Chromium. These pin the pieces that have to agree with each other.
  const helper = readFileSync(new URL('./printReport.ts', import.meta.url), 'utf8');
  const appCss = readFileSync(new URL('../../app.css', import.meta.url), 'utf8');

  test('only WebKit gets the block rows, and a failure there still prints', () => {
    expect(helper).toContain('if (isWebKitEngine(win.navigator.userAgent)) {');
    expect(helper).toMatch(/try \{\s*keepRowsWhole\(root\);\s*\} catch \{/);
  });

  test('the classes the helper sets are the ones the stylesheet lays out', () => {
    for (const name of ['print-row', 'print-rows', 'print-keep', 'measuring']) {
      expect(helper).toContain(`'${name}'`);
    }
    expect(appCss).toContain('.print-root.measuring { display: block; position: absolute;');
    expect(appCss).toContain('.print-root tr.print-row { display: table; table-layout: fixed; width: 100%; break-inside: avoid; }');
    expect(appCss).toContain('.print-root .print-keep { break-inside: avoid; }');
    // A row about half a page tall or more, and the block holding it, may break.
    for (const name of ['print-row-tall', 'print-keep-loose']) expect(helper).toContain(`'${name}'`);
    expect(appCss).toContain('.print-root tr.print-row.print-row-tall, .print-root .print-keep.print-keep-loose { break-inside: auto; }');
  });

  test('the measuring class never outlives the measurement', () => {
    expect(helper).toMatch(/finally \{\s*root\.classList\.remove\(MEASURING_CLASS\);/);
  });
});
