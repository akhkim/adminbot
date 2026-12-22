// One LaTeX paper as the lab checks read it: the root file with every \input and \include inlined,
// comments stripped, and the few regions the checks look at (front matter, abstract,
// acknowledgments, bibliography, appendix) located once.
//
// Comments go first because the lab template keeps whole alternative blocks commented out -- a
// funder line that does not apply, a `% \arxivfalse` -- and a check that read them would report
// text the PDF does not print.

export type PaperSource = {
  /** The root file's path inside the zip. */
  root: string;
  /** The whole paper, inlined and with comments stripped. */
  text: string;
  /** Everything before \begin{abstract} (or \maketitle): title, authors, affiliations. */
  frontMatter: string;
  abstract: string;
  /** The acknowledgments body, or undefined when the paper has none. */
  acknowledgments?: string;
  /** Offset of the bibliography command in `text`, or -1. */
  bibliographyAt: number;
  /** Offset of \appendix (or \begin{appendices}) in `text`, or -1. */
  appendixAt: number;
  /** Every .bib file, joined: only key lookups read it. */
  bib: string;
  /** The paper is set up for double-blind review (author "Anonymous", a venue's review mode). */
  anonymous: boolean;
};

const MAX_INLINE_DEPTH = 10;

/** The paper in `files`, or undefined when no file has a \documentclass. */
export function paperSource(files: ReadonlyMap<string, string>): PaperSource | undefined {
  const root = rootFile(files);
  if (!root) {
    return undefined;
  }
  const text = inline(root, files, 0, new Set());
  const abstractStart = firstOf(text, [/\\begin\s*\{abstract\}/u, /\\maketitle\b/u]);
  const abstractMatch = /\\begin\s*\{abstract\}([\s\S]*?)\\end\s*\{abstract\}/u.exec(text);
  const bib = [...files]
    .filter(([name]) => /\.bib$/iu.test(name))
    .map(([, content]) => content)
    .join("\n");
  return {
    root,
    text,
    frontMatter: abstractStart >= 0 ? text.slice(0, abstractStart) : text.slice(0, 4000),
    abstract: abstractMatch?.[1] ?? "",
    acknowledgments: acknowledgmentsOf(text),
    bibliographyAt: firstOf(text, [
      /\\bibliography\s*\{/u,
      /\\printbibliography\b/u,
      /\\begin\s*\{thebibliography\}/u,
    ]),
    appendixAt: firstOf(text, [/\\appendix\b/u, /\\begin\s*\{appendices\}/u]),
    bib,
    anonymous: isAnonymousSubmission(text),
  };
}

/** Text before an unescaped % on each line. */
export function stripComments(tex: string): string {
  return tex
    .split("\n")
    .map((line) => {
      const match = /(^|[^\\])%/u.exec(line);
      return match ? line.slice(0, match.index + match[1].length) : line;
    })
    .join("\n");
}

/** Text without \iffalse...\fi and comment environments, which LaTeX skips like a % line. */
export function withoutDisabledBlocks(tex: string): string {
  return tex
    .replace(/\\iffalse\b[\s\S]*?\\fi\b/gu, "")
    .replace(/\\begin\s*\{comment\}[\s\S]*?\\end\s*\{comment\}/gu, "");
}

/** The brace argument of every `\name{...}`, nested braces included, in order. */
export function commandArguments(tex: string, name: string): string[] {
  return commandSpans(tex, name).map(({ argument }) => argument);
}

/** `tex` with every use of these commands removed, arguments and all. */
export function withoutCommands(tex: string, names: readonly string[]): string {
  let result = tex;
  for (const name of names) {
    for (const { start, end } of commandSpans(result, name).toReversed()) {
      result = result.slice(0, start) + result.slice(end);
    }
  }
  return result;
}

/** Top-level uses of `\name`, with its optional [..] and its {..} when it has one. */
function commandSpans(
  tex: string,
  name: string,
): { start: number; end: number; argument: string }[] {
  const spans: { start: number; end: number; argument: string }[] = [];
  let from = 0;
  for (const match of tex.matchAll(
    new RegExp(`\\\\${name}(?![a-zA-Z@])\\s*(?:\\[[^\\]]*\\])?(\\s*\\{)?`, "gu"),
  )) {
    if (match.index < from) {
      continue;
    }
    const open = match.index + match[0].length;
    let end = open;
    for (let depth = match[1] ? 1 : 0; depth > 0 && end < tex.length; end += 1) {
      if (tex[end] === "\\") {
        end += 1;
      } else if (tex[end] === "{") {
        depth += 1;
      } else if (tex[end] === "}") {
        depth -= 1;
      }
    }
    spans.push({ start: match.index, end, argument: match[1] ? tex.slice(open, end - 1) : "" });
    from = end;
  }
  return spans;
}

/** Everything before the first \section: the preamble, the title block and the abstract. */
export function textBeforeFirstSection(tex: string): string {
  const section = tex.search(/\\section\*?\s*[[{]/u);
  return section >= 0 ? tex.slice(0, section) : "";
}

/** The root: main.tex when it has a \documentclass, else the shallowest file that does. */
function rootFile(files: ReadonlyMap<string, string>): string | undefined {
  const candidates = [...files.keys()]
    .filter((name) => /\.tex$/iu.test(name))
    .filter((name) => /\\documentclass\b/u.test(stripComments(files.get(name)!)))
    .toSorted(
      (a, b) =>
        Number(!/(^|\/)main\.tex$/iu.test(a)) - Number(!/(^|\/)main\.tex$/iu.test(b)) ||
        a.split("/").length - b.split("/").length ||
        a.localeCompare(b),
    );
  return candidates[0];
}

function inline(
  name: string,
  files: ReadonlyMap<string, string>,
  depth: number,
  seen: Set<string>,
): string {
  if (depth > MAX_INLINE_DEPTH || seen.has(name)) {
    return "";
  }
  const text = stripComments(files.get(name) ?? "");
  const nextSeen = new Set(seen).add(name);
  return text.replace(/\\(?:input|include|subfile)\s*\{([^}]+)\}/gu, (whole, target: string) => {
    const resolved = resolveInclude(target.trim(), files);
    return resolved ? inline(resolved, files, depth + 1, nextSeen) : whole;
  });
}

/** Overleaf resolves \input against the project root; try the name with and without `.tex`. */
function resolveInclude(target: string, files: ReadonlyMap<string, string>): string | undefined {
  const bare = target.replace(/^\.\//u, "");
  for (const candidate of [bare, `${bare}.tex`]) {
    if (files.has(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

function firstOf(text: string, patterns: readonly RegExp[]): number {
  const positions = patterns
    .map((pattern) => pattern.exec(text)?.index ?? -1)
    .filter((index) => index >= 0);
  return positions.length ? Math.min(...positions) : -1;
}

const ACK_HEADING =
  /\\(?:section|subsection|subsubsection|paragraph)\*?\s*\{\s*Acknowledge?ments?\s*\}/iu;
const ACK_ENVIRONMENT = /\\begin\s*\{(acks?|acknowledge?ments?)\}([\s\S]*?)\\end\s*\{\1\}/iu;
const ACK_END =
  /\\(?:section|subsection|appendix\b|bibliography\b|bibliographystyle\b|printbibliography\b|clearpage\b|newpage\b|cleardoublepage\b)|\\begin\s*\{thebibliography\}|\\end\s*\{document\}/u;

function acknowledgmentsOf(text: string): string | undefined {
  const environment = ACK_ENVIRONMENT.exec(text);
  if (environment) {
    return environment[2];
  }
  const heading = ACK_HEADING.exec(text);
  if (!heading) {
    return undefined;
  }
  const rest = text.slice(heading.index + heading[0].length);
  const end = ACK_END.exec(rest);
  return end ? rest.slice(0, end.index) : rest;
}

// Venue styles in their anonymous (submission) mode. Each venue's camera-ready option is the
// absence of these: NeurIPS [final]/[preprint], ICML [accepted], ICLR \iclrfinalcopy.
const ANONYMOUS_MODE = [
  /\\usepackage\s*\[[^\]]*\b(?:review|submission|anonymous)\b[^\]]*\]\s*\{[^}]*\}/u,
  /\\documentclass\s*\[[^\]]*\b(?:anonymous|review)\b[^\]]*\]/u,
  /\\usepackage\s*(?:\[(?![^\]]*\b(?:final|preprint)\b)[^\]]*\])?\s*\{neurips_\d+\}/u,
  /\\usepackage\s*(?:\[(?![^\]]*\baccepted\b)[^\]]*\])?\s*\{icml\d+\}/u,
  // The lab's ACL template switches its public blocks off with \arxivfalse.
  /\\arxivfalse\b/u,
];

/** Whether the (comment-stripped) paper is set up as a double-blind submission. */
export function isAnonymousSubmission(text: string): boolean {
  if (/\\author\s*(?:\[[^\]]*\])?\s*\{\s*Anonymous\b/iu.test(text)) {
    return true;
  }
  // The official line loads two packages at once: \usepackage{iclr2026_conference,times}.
  if (
    /\\usepackage\s*\{[^}]*\biclr\d+_conference\b[^}]*\}/u.test(text) &&
    !/\\iclrfinalcopy\b/u.test(text)
  ) {
    return true;
  }
  return ANONYMOUS_MODE.some((pattern) => pattern.test(text));
}

/** LaTeX reduced to roughly the words it prints, for matching names in it. */
export function plainText(tex: string): string {
  return (
    tex
      // A \\ line break first, or the command pass below reads "\\Beijing" as a \Beijing macro.
      .replace(/\\\\/gu, " ")
      .replace(/\\textsuperscript\s*\{[^}]*\}/gu, " ")
      .replace(/\$[^$]*\$/gu, " ")
      .replace(/\\"\{?([a-zA-Z])\}?/gu, "$1")
      .replace(/\\[a-zA-Z@]+\*?/gu, " ")
      .replace(/[{}~\\]/gu, " ")
      .replace(/\s+/gu, " ")
      .trim()
  );
}
