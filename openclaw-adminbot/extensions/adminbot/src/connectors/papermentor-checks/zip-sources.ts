// The .tex and .bib files of an uploaded Overleaf zip, read straight from the upload's bytes.
//
// The lab checks (lab-checks.ts) read the paper's source themselves rather than waiting for
// papermentor-pdf to extract it: they cost nothing, need no model provider, and must still run when
// the paid review cannot (no provider credit, a failed build). So this file reads the zip itself.
//
// Deliberately small: the central directory, stored and deflated entries, nothing else. No ZIP64,
// no encryption, no multi-disk. An entry it cannot read is skipped, never guessed at. Every size is
// capped before anything is inflated, because the zip is somebody else's file: a small upload that
// inflates to gigabytes must stop at the cap, not fill the host's memory.
import { inflateRawSync } from "node:zlib";

export type ZipTextSources = {
  /** Path inside the zip (forward slashes, no leading `./`) to the file's text. */
  files: Map<string, string>;
};

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const TEXT_FILE = /\.(tex|bib)$/iu;

export const ZIP_SOURCE_LIMITS = {
  /** One source file, inflated. A .tex past this is not a paper. */
  maxFileBytes: 5 * 1024 * 1024,
  /** Every source file together, inflated. */
  maxTotalBytes: 30 * 1024 * 1024,
  maxFiles: 2000,
};

/** The zip's .tex and .bib files, or undefined when the bytes are not a zip this can read. */
export function zipTextSources(
  zip: Buffer,
  limits: typeof ZIP_SOURCE_LIMITS = ZIP_SOURCE_LIMITS,
): ZipTextSources | undefined {
  const eocd = findEndOfCentralDirectory(zip);
  if (eocd === undefined) {
    return undefined;
  }
  const entries = zip.readUInt16LE(eocd + 10);
  let offset = zip.readUInt32LE(eocd + 16);
  const files = new Map<string, string>();
  let total = 0;
  for (let index = 0; index < entries && files.size < limits.maxFiles; index += 1) {
    if (offset + 46 > zip.length || zip.readUInt32LE(offset) !== CENTRAL_SIGNATURE) {
      break;
    }
    const flags = zip.readUInt16LE(offset + 8);
    const method = zip.readUInt16LE(offset + 10);
    const compressedSize = zip.readUInt32LE(offset + 20);
    const size = zip.readUInt32LE(offset + 24);
    const nameLength = zip.readUInt16LE(offset + 28);
    const extraLength = zip.readUInt16LE(offset + 30);
    const commentLength = zip.readUInt16LE(offset + 32);
    const localOffset = zip.readUInt32LE(offset + 42);
    const name = zip.toString("utf8", offset + 46, offset + 46 + nameLength);
    offset += 46 + nameLength + extraLength + commentLength;

    const clean = cleanName(name);
    // Bit 0 is encryption. 0xffffffff sizes are ZIP64, which a paper's source never needs.
    if (
      !clean ||
      !TEXT_FILE.test(clean) ||
      flags & 1 ||
      (method !== 0 && method !== 8) ||
      size > limits.maxFileBytes ||
      compressedSize === 0xffffffff ||
      total + size > limits.maxTotalBytes
    ) {
      continue;
    }
    const data = localData(zip, localOffset, compressedSize);
    if (!data) {
      continue;
    }
    let bytes: Buffer;
    try {
      // The declared size is the zip's own claim; maxOutputLength holds even when it lies.
      bytes = method === 0 ? data : inflateRawSync(data, { maxOutputLength: limits.maxFileBytes });
    } catch {
      continue;
    }
    total += bytes.length;
    if (total > limits.maxTotalBytes) {
      break;
    }
    files.set(clean, bytes.toString("utf8"));
  }
  return { files };
}

function findEndOfCentralDirectory(zip: Buffer): number | undefined {
  // The record is 22 bytes plus a comment of at most 65,535.
  const floor = Math.max(0, zip.length - 22 - 0xffff);
  for (let offset = zip.length - 22; offset >= floor; offset -= 1) {
    if (zip.readUInt32LE(offset) === EOCD_SIGNATURE) {
      return offset;
    }
  }
  return undefined;
}

function localData(zip: Buffer, offset: number, compressedSize: number): Buffer | undefined {
  if (offset + 30 > zip.length || zip.readUInt32LE(offset) !== LOCAL_SIGNATURE) {
    return undefined;
  }
  const start = offset + 30 + zip.readUInt16LE(offset + 26) + zip.readUInt16LE(offset + 28);
  const end = start + compressedSize;
  return end <= zip.length ? zip.subarray(start, end) : undefined;
}

/** A relative path with no `..`, hidden part or papermentor output folder, or undefined. */
function cleanName(name: string): string | undefined {
  const parts = name
    .replace(/\\/gu, "/")
    .split("/")
    .filter((part) => part && part !== ".");
  if (
    !parts.length ||
    parts.some((part) => part === ".." || part.startsWith(".")) ||
    parts[0] === "__MACOSX"
  ) {
    return undefined;
  }
  return parts.join("/");
}
