import {
  isOpenReviewProfileId,
  type OpenReviewAffiliation,
} from "../contracts/openreview-alumni.js";
import { OpenReviewLoginError } from "../contracts/openreview-citation-checks.js";
import type {
  CachedOpenReviewPaper,
  CachedOpenReviewProfile,
} from "../persistence/sqlite.openreview-alumni.js";
import { createOpenReviewSession, type OpenReviewSessionOptions } from "./openreview-session.js";

const BASE = "https://api2.openreview.net";
const PAGE_SIZE = 100;
const TIMEOUT_MS = 10_000;

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function dateParts(value: unknown) {
  const match = /^((?:19|20)\d{2})(?:-(0[1-9]|1[0-2])(?:-\d{2})?)?$/u.exec(String(value));
  return {
    year: match ? Number(match[1]) : null,
    month: match?.[2] ? match[1] + "-" + match[2] : null,
  };
}

function affiliation(row: unknown): OpenReviewAffiliation | undefined {
  const entry = record(row);
  const institution = record(entry.institution);
  const name = text(institution.name) || text(institution.domain);
  if (!name) {
    return;
  }
  const start = dateParts(entry.start);
  const end = dateParts(entry.end);
  return {
    start_month: start.month,
    end_month: end.month,
    start_year: start.year,
    end_year: end.year,
    affiliation: name,
    position: text(entry.position),
  };
}

function publicField(content: Record<string, unknown>, key: string): unknown {
  const field = record(content[key]);
  return field.readers === undefined || list(field.readers).includes("everyone")
    ? field.value
    : undefined;
}

function paper(note: Record<string, unknown>): CachedOpenReviewPaper | undefined {
  const content = record(note.content);
  const id = text(note.id);
  const title = text(publicField(content, "title"));
  const venueId = text(publicField(content, "venueid"));
  const acceptedAt = note.pdate;
  if (
    !id ||
    note.forum !== id ||
    note.ddate ||
    !list(note.readers).includes("everyone") ||
    !title ||
    typeof acceptedAt !== "number" ||
    !Number.isFinite(acceptedAt) ||
    acceptedAt <= 0 ||
    /(?:^|\/)(?:Withdrawn|Rejected|Desk_Rejected|Submitted|Submission|Blind_Submission)(?:\/|$)/iu.test(
      venueId,
    )
  ) {
    return;
  }
  const year =
    Number(/\/((?:19|20)\d{2})(?:\/|$)/u.exec(venueId)?.[1]) ||
    new Date(acceptedAt).getUTCFullYear();
  if (!Number.isFinite(year)) {
    return;
  }
  return {
    id,
    year,
    title,
    venue: text(publicField(content, "venue")) || venueId || null,
    acceptedAt,
    ...(typeof note.tmdate === "number" && Number.isFinite(note.tmdate)
      ? { modifiedAt: note.tmdate }
      : {}),
    authorIds: [
      ...new Set(
        [
          ...list(publicField(content, "authorids")),
          ...list(publicField(content, "authors")).map((author) => record(author).username),
        ].filter(isOpenReviewProfileId),
      ),
    ],
    keywords: list(publicField(content, "keywords")).map(text).filter(Boolean),
  };
}

export function createOpenReviewAlumniReader(options: OpenReviewSessionOptions) {
  const session = createOpenReviewSession({
    ...options,
    redirect: "error",
    loginRetryDelaysMs: [],
  });

  async function json(response: Response) {
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error("OpenReview alumni request failed (HTTP " + response.status + ")");
    }
    return record(await response.json());
  }

  return {
    async verifyAccess() {
      const response = await session.get(BASE + "/profiles?limit=1&select=id", TIMEOUT_MS);
      if (response.status === 403) {
        await response.body?.cancel().catch(() => undefined);
        throw new OpenReviewLoginError("OpenReview rejected the access token", true, 403);
      }
      const body = await json(response);
      if (!Array.isArray(body.profiles)) {
        throw new Error("OpenReview returned an invalid API response");
      }
    },
    async profiles(
      ids: string[],
      checkedAt: number,
    ): Promise<Map<string, CachedOpenReviewProfile>> {
      const body = await json(
        await session.request(BASE + "/profiles/search", TIMEOUT_MS, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids }),
        }),
      );
      if (!Array.isArray(body.profiles)) {
        throw new Error("OpenReview returned an invalid profile response");
      }
      const profiles = new Map<string, CachedOpenReviewProfile>();
      for (const raw of body.profiles) {
        const profile = record(raw);
        const id = profile.id;
        if (!isOpenReviewProfileId(id)) {
          continue;
        }
        const content = record(profile.content);
        const visible = list(profile.readers).includes("everyone");
        const history = visible
          ? list(content.history)
              .map(affiliation)
              .filter((entry) => entry !== undefined)
          : [];
        const aliases = [
          ...new Set([
            id,
            ...list(content.names)
              .map((name) => record(name).username)
              .filter(isOpenReviewProfileId),
          ]),
        ];
        const cached = { id, found: true, aliases, history, checkedAt, publicHistory: visible };
        for (const alias of aliases) {
          profiles.set(alias, cached);
        }
      }
      return profiles;
    },
    async papers(id: string, since?: number, after?: string) {
      const url = new URL(BASE + "/notes");
      url.searchParams.set("content.authorids", id);
      url.searchParams.set("limit", String(PAGE_SIZE));
      url.searchParams.set("sort", "id:asc");
      if (since !== undefined) {
        url.searchParams.set("mintmdate", String(since));
      }
      if (after) {
        url.searchParams.set("after", after);
      }
      const body = await json(await session.get(url.href, TIMEOUT_MS));
      if (!Array.isArray(body.notes)) {
        throw new Error("OpenReview returned an invalid publication response");
      }
      const notes = body.notes.map(record);
      const next = notes.length >= PAGE_SIZE ? text(notes.at(-1)?.id) : undefined;
      if ((next === after && next !== undefined) || next === "") {
        throw new Error("OpenReview returned an invalid publication cursor");
      }
      return {
        papers: notes.map(paper).filter((entry) => entry !== undefined),
        seenIds: notes.map((note) => text(note.id)).filter(Boolean),
        next,
      };
    },
  };
}

export type OpenReviewAlumniReader = ReturnType<typeof createOpenReviewAlumniReader>;
