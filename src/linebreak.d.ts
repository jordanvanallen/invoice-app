/** The Unicode line breaking rules, as pdfmake applies them (it depends on this same package). */
declare module 'linebreak' {
  export default class LineBreaker {
    constructor(text: string);
    /** The next place a line may be broken, or null after the last. `position` is where the next line would start. */
    nextBreak(): { position: number; required: boolean } | null;
  }
}
