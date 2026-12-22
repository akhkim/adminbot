// Crossref returns family names here. The other adapters join full display names.
// Compare whole tokens with multiplicity, so "Li" cannot match "Lin" and two Lees need two entries.
function tokens(value: string): string[] {
  return (
    value
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

export const INCOMPLETE_AUTHORS =
  "Full author list unavailable or abbreviated. Compare the source bibliography with the publisher.";

export function authorIssue(
  cited: string | undefined,
  indexed: string | undefined,
  strict: boolean,
): string | undefined {
  if (
    !cited ||
    !indexed?.trim() ||
    !tokens(indexed).length ||
    /\bet\s+al\b|…|\.{3}|\band others\b/iu.test(cited + " " + indexed)
  ) {
    return strict ? INCOMPLETE_AUTHORS : undefined;
  }
  const available = new Map<string, number>();
  for (const token of tokens(cited)) {
    available.set(token, (available.get(token) ?? 0) + 1);
  }
  const missing: string[] = [];
  for (const author of indexed.split(",")) {
    const family = tokens(author).at(-1);
    if (!family) {
      continue;
    }
    const remaining = available.get(family) ?? 0;
    if (remaining) {
      available.set(family, remaining - 1);
    } else {
      missing.push(author.trim());
    }
  }
  if (!missing.length) {
    return undefined;
  }
  return `Check the full author list. Could not match ${missing.length} indexed ${missing.length === 1 ? "name" : "names"}: ${missing.slice(0, 5).join(", ")}${missing.length > 5 ? "…" : ""}. Verify against the publisher.`;
}
