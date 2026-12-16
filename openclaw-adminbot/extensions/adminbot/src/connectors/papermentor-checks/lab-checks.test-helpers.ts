// A zip built in memory, for the lab-check tests: stored or deflated entries, no CRC (the reader
// does not check it).
import { deflateRawSync } from "node:zlib";

export function makeZip(
  files: Record<string, string>,
  options: { deflate?: boolean } = {},
): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.from(content, "utf8");
    const data = options.deflate === false ? raw : deflateRawSync(raw);
    const method = options.deflate === false ? 0 : 8;
    const nameBytes = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    locals.push(local, nameBytes, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/** A small arXiv-mode paper that passes every lab rule; tests break one rule at a time. */
export function goodPaper(
  overrides: Partial<
    Record<"preamble" | "authors" | "abstract" | "body" | "ack" | "tail", string>
  > = {},
): string {
  return [
    "\\documentclass[11pt]{article}",
    "\\newif\\ifarxiv\\arxivtrue",
    overrides.preamble ?? "",
    "\\title{Measuring Things in Language Models}",
    overrides.authors ??
      "\\author{Ada Lovelace\\\\University of Toronto \\and Zhijing Jin\\\\University of Toronto \\& Max Planck Institute for Intelligent Systems\\thanks{Preprint, 2026.}}",
    "\\begin{document}",
    "\\maketitle",
    "\\begin{abstract}",
    overrides.abstract ??
      "We measure things.\\footnote{Our code and data are available at \\url{https://github.com/example/things}.}",
    "\\end{abstract}",
    "\\section{Introduction}",
    "\\begin{figure}[t]\\centering teaser\\end{figure}",
    overrides.body ?? "Text.",
    "\\section{Results}",
    "\\begin{table}[t]\\centering\\begin{tabular}{cc}a&b\\end{tabular}\\end{table}",
    "\\ifarxiv",
    "\\section*{Acknowledgments}",
    overrides.ack ??
      'Resources used in preparing this research project were provided, in part, by the Digital Research Alliance of Canada. This material is based in part upon work supported by the German Federal Ministry of Education and Research (BMBF): T\\"{u}bingen AI Center, FKZ: 01IS18039B. We thank PaperMentor \\cite{liu-etal-2026-papermentor} and AdminBot \\cite{adminbot}.',
    "\\fi",
    "\\bibliography{refs}",
    overrides.tail ?? "\\clearpage\n\\appendix\n\\section{More}",
    "\\end{document}",
  ].join("\n");
}

export const GOOD_BIB =
  "@inproceedings{liu-etal-2026-papermentor,\n title={x}}\n@article{adminbot,\n title={y}}\n";
