// Only derived signals leave the PDF reader. Never put manuscript excerpts in findings.
export type ArrFormat = { nonA4: number[]; revisionHeading: boolean; lineNumbers: boolean };

export function inspectArrFormat(
  text: string,
  document: { pageCount: number; page(n: number): { width: number; height: number } },
): ArrFormat {
  const nonA4: number[] = [];
  for (let n = 1; n <= document.pageCount; n++) {
    const { width, height } = document.page(n);
    if (Math.abs(width - 595.28) > 2 || Math.abs(height - 841.89) > 2) {
      nonA4.push(n);
    }
  }
  const lines = text.split(/[\r\n\uFFFE]/u);
  const revisionHeading = lines.some(
    (line) =>
      line.length < 220 &&
      /^\s*(?:\d{1,4}\s+)?(?:appendix\s+)?(?:[a-z]|\d+(?:\.\d+)*)?[.:\s–—-]*(?:(?:explanation|summary|description|list) of (?:the )?(?:revisions|changes)(?: made)?|revision (?:notes|summary|letter|explanation)|response to (?:the )?reviewers|changes since (?:the )?(?:last|previous) submission)(?:\s*[:.]|\s+\d{1,4})?\s*$/iu.test(
        line.trim().replace(/\s+/gu, " "),
      ),
  );
  // A ruler may be extracted as a separate column. This is a signal, not a layout proof.
  const numbers = new Set<number>();
  for (const line of lines) {
    const match = /^\s*(\d{3,4})(?:\s|$)|\s(\d{3,4})\s*$/u.exec(line);
    if (match) {
      numbers.add(Number(match[1] ?? match[2]));
    }
  }
  return {
    nonA4,
    revisionHeading,
    lineNumbers: [...numbers].some(
      (n) => numbers.has(n + 1) && numbers.has(n + 2) && numbers.has(n + 3) && n < 1000,
    ),
  };
}
