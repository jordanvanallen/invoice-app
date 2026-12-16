# Fonts for PDFs

The PDFs are set in Roboto, which comes with pdfmake. These two fonts draw what Roboto cannot:
Chinese, Japanese and Korean writing, and emoji (in outline). The app reads them from its
resources the first time a PDF needs one (`src/lib/pdf/fallbackFonts.ts`); they are bundled as
`pdf-fonts/` (`bundle.resources` in `tauri.conf.json`).

Both are under the SIL Open Font License 1.1 (the `OFL-*.txt` files beside them) and both are
modified versions of the originals:

- `NotoSansCJKsc-Regular.otf`: Noto Sans CJK SC Regular, © 2014-2021 Adobe (http://www.adobe.com/),
  from https://github.com/notofonts/noto-cjk (`Sans/OTF/SimplifiedChinese`). Cut down to one glyph
  per character, which takes it from 16 MB to 10.6 MB, and given Roboto's line height so that a line
  holding its glyphs is no taller than any other:

      pyftsubset NotoSansCJKsc-Regular.otf --unicodes='*' --layout-features='' \
        --drop-tables+=vhea,vmtx,VORG,BASE,DSIG --name-IDs='*' --notdef-outline

  then, with fontTools, `hhea` ascent 928, descent -244, line gap 0, and the same in `OS/2`.

- `NotoEmoji-Regular.ttf`: Noto Emoji, © 2013 Google LLC, from
  https://github.com/google/fonts (`ofl/notoemoji`). The regular weight of the variable font:

      fonttools varLib.instancer 'NotoEmoji[wght].ttf' wght=400

After replacing either file, run `npm test`: `fontCoverage.test.ts` prints the new value for the
character list in `src/lib/pdf/fontCoverageData.ts`.
