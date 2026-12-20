import { randomUUID } from "node:crypto";
import {
  createOpenReviewAlumniReader,
  type OpenReviewAlumniReader,
} from "../connectors/openreview-alumni.js";
import { postOpenReviewIdentity } from "../connectors/openreview-session.js";
import { adminBotIsAlumniMember, type AdminBotLabMember } from "../contracts/actions.js";
import {
  isOpenReviewProfileId,
  type OpenReviewAffiliation,
  type OpenReviewRosterExport,
  type OpenReviewVerificationMethod,
} from "../contracts/openreview-alumni.js";
import { OpenReviewLoginError } from "../contracts/openreview-citation-checks.js";
import {
  OPENREVIEW_REFRESH_MS,
  type OpenReviewAlumniStore,
  type OpenReviewScan,
} from "../persistence/sqlite.openreview-alumni.js";
import {
  buildOpenReviewAlumniReport,
  exportOpenReview,
} from "../workflows/members/openreview-alumni.js";

const PROFILE_BATCH = 50;
const RETRY_MS = 60 * 60_000;
const CHECK_MS = 2 * 60_000;
const VERIFICATION_MS = 5 * 60_000;
const TOKEN_LIFETIME_SECONDS = 7 * 24 * 60 * 60;
type OpenReviewVerification = {
  id: string;
  token: string;
  method: OpenReviewVerificationMethod;
  expiresAt: number;
};
type OpenReviewConnectResult =
  | "connected"
  | "busy"
  | "rejected"
  | "code_rejected"
  | "expired"
  | "unsupported_verification"
  | "rate_limited"
  | "unavailable"
  | { verification_id: string; method: OpenReviewVerificationMethod };

function eligible(member: AdminBotLabMember): boolean {
  return member.status !== "external" || adminBotIsAlumniMember(member);
}

function newRoleKey(entry: OpenReviewAffiliation): string {
  return JSON.stringify([
    entry.start_year,
    entry.start_month,
    entry.affiliation.trim().toLowerCase(),
    entry.position.trim().toLowerCase(),
  ]);
}

function needsVenueRefresh(scan: OpenReviewScan | undefined): boolean {
  return scan?.papers.some((paper) => paper.venue === undefined) ?? false;
}

export class OpenReviewAlumni {
  private readonly owner = randomUUID();
  private configuredReader?: OpenReviewAlumniReader;
  private readonly fetchOpenReview: typeof fetch;
  private connectedReader?: OpenReviewAlumniReader;
  private memberConnectedReader?: OpenReviewAlumniReader;
  private readonly verifications = new Map<string, OpenReviewVerification>();
  private readonly signingIn = new Set<string>();
  private firstCheck?: NodeJS.Timeout;
  private timer?: NodeJS.Timeout;
  private closed = false;

  constructor(
    private readonly db: OpenReviewAlumniStore,
    private readonly members: () => AdminBotLabMember[],
    options: {
      username?: string;
      password?: string;
      token?: string;
      fetchImpl?: typeof fetch;
      now?: () => number;
    },
  ) {
    this.now = options.now ?? Date.now;
    const fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.fetchOpenReview = async (url, init) => {
      if (this.closed || !db.reserveRequest(this.now())) {
        throw new Error("OpenReview alumni request budget unavailable");
      }
      const response = await fetchImpl(url, init);
      if (!this.closed && response.status === 429) {
        const value = response.headers.get("retry-after")?.trim();
        const after =
          value && /^\d+$/u.test(value)
            ? this.now() + Number(value) * 1000
            : Date.parse(value ?? "");
        db.deferRequests(
          Number.isFinite(after) && after > this.now() ? after : this.now() + RETRY_MS,
        );
      }
      return response;
    };
    const credentials = options.token
      ? { token: options.token }
      : options.username && options.password
        ? { username: options.username, password: options.password }
        : undefined;
    if (credentials) {
      this.configuredReader = createOpenReviewAlumniReader({
        ...credentials,
        fetchImpl: this.fetchOpenReview,
      });
    }
  }

  private readonly now: () => number;

  private get reader() {
    return this.connectedReader ?? this.configuredReader ?? this.memberConnectedReader;
  }

  get configured(): boolean {
    return this.reader !== undefined;
  }

  private useToken(token: string, scope: "admin" | "member" = "admin"): OpenReviewConnectResult {
    if (this.closed) {
      return "unavailable";
    }
    const reader = createOpenReviewAlumniReader({ token, fetchImpl: this.fetchOpenReview });
    if (scope === "member") {
      this.memberConnectedReader = reader;
    } else {
      this.connectedReader = reader;
    }
    this.start();
    return "connected";
  }

  async connect(
    token: string,
    scope: "admin" | "member" = "admin",
  ): Promise<OpenReviewConnectResult> {
    if (this.closed) {
      return "unavailable";
    }
    if (!this.ready()) {
      return "rate_limited";
    }
    const reader = createOpenReviewAlumniReader({ token, fetchImpl: this.fetchOpenReview });
    try {
      await reader.verifyAccess();
    } catch (error) {
      if (error instanceof OpenReviewLoginError && error.credentialsRejected) {
        return "rejected";
      }
      return !this.closed && !this.ready() ? "rate_limited" : "unavailable";
    }
    return this.useToken(token, scope);
  }

  async signIn(
    sessionId: string,
    input: { email: string; password: string } | { verificationId: string; code: string },
    scope: "admin" | "member" = "admin",
  ): Promise<OpenReviewConnectResult> {
    if (this.closed) {
      return "unavailable";
    }
    if (!this.ready()) {
      return "rate_limited";
    }
    if (this.signingIn.has(sessionId)) {
      return "busy";
    }
    for (const [id, state] of this.verifications) {
      if (state.expiresAt <= this.now()) {
        this.verifications.delete(id);
      }
    }
    this.signingIn.add(sessionId);
    try {
      if ("email" in input) {
        this.verifications.delete(sessionId);
        const response = await postOpenReviewIdentity(
          this.fetchOpenReview,
          "/login",
          {
            id: input.email,
            password: input.password,
            expiresIn: TOKEN_LIFETIME_SECONDS,
          },
          undefined,
          "error",
        );
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          return this.signInFailure(response.status, "rejected");
        }
        const body = await response.json();
        if (this.closed) {
          return "unavailable";
        }
        if (body?.mfaPending === true) {
          return await this.beginVerification(sessionId, body);
        }
        return typeof body?.token === "string" && body.token
          ? this.useToken(body.token, scope)
          : "unavailable";
      }
      const state = this.verifications.get(sessionId);
      if (!state || state.id !== input.verificationId) {
        return "expired";
      }
      const response = await postOpenReviewIdentity(
        this.fetchOpenReview,
        "/mfa/verify",
        {
          mfaPendingToken: state.token,
          method: state.method,
          code: input.code,
        },
        undefined,
        "error",
      );
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        return this.signInFailure(response.status, "code_rejected");
      }
      const body = await response.json();
      if (typeof body?.token !== "string" || !body.token) {
        return "unavailable";
      }
      this.verifications.delete(sessionId);
      return this.useToken(body.token, scope);
    } catch {
      return !this.closed && !this.ready() ? "rate_limited" : "unavailable";
    } finally {
      this.signingIn.delete(sessionId);
    }
  }

  private async beginVerification(
    sessionId: string,
    body: { mfaPendingToken?: unknown; mfaMethods?: unknown; preferredMethod?: unknown },
  ): Promise<OpenReviewConnectResult> {
    if (typeof body.mfaPendingToken !== "string" || !body.mfaPendingToken) {
      return "unavailable";
    }
    const methods = Array.isArray(body.mfaMethods)
      ? body.mfaMethods.filter(
          (method): method is OpenReviewVerificationMethod =>
            method === "totp" || method === "emailOtp",
        )
      : [];
    const method = methods.find((candidate) => candidate === body.preferredMethod) ?? methods[0];
    if (!method) {
      return "unsupported_verification";
    }
    if (method === "emailOtp") {
      const response = await postOpenReviewIdentity(
        this.fetchOpenReview,
        "/mfa/challenge",
        {
          mfaPendingToken: body.mfaPendingToken,
          method,
        },
        undefined,
        "error",
      );
      await response.body?.cancel().catch(() => undefined);
      if (!response.ok) {
        return this.signInFailure(response.status, "unavailable");
      }
    }
    if (this.closed) {
      return "unavailable";
    }
    const id = randomUUID();
    this.verifications.set(sessionId, {
      id,
      token: body.mfaPendingToken,
      method,
      expiresAt: this.now() + VERIFICATION_MS,
    });
    return { verification_id: id, method };
  }

  private signInFailure(
    status: number,
    rejected: "rejected" | "code_rejected" | "unavailable",
  ): OpenReviewConnectResult {
    if (status === 429) {
      return "rate_limited";
    }
    return status === 400 || status === 401 || status === 403 ? rejected : "unavailable";
  }

  start() {
    if (!this.reader || this.closed) {
      return;
    }
    const tick = () => {
      void this.sweep().catch((error: unknown) => {
        console.warn(
          "adminbot: OpenReview alumni sweep failed",
          error instanceof Error ? error.name : "",
        );
      });
    };
    clearTimeout(this.firstCheck);
    this.firstCheck = setTimeout(tick, 0).unref();
    this.timer ??= setInterval(tick, CHECK_MS).unref();
  }

  close() {
    this.closed = true;
    this.connectedReader = undefined;
    this.memberConnectedReader = undefined;
    this.verifications.clear();
    clearTimeout(this.firstCheck);
    clearInterval(this.timer);
    this.db.release(this.owner);
  }

  private scan(member: AdminBotLabMember): OpenReviewScan | undefined {
    const scan = this.db.scan(member.id);
    return scan?.profileId === member.openreview_id?.trim() ? scan : undefined;
  }

  private ready() {
    return !this.closed && this.db.nextRequestAt(this.now()) <= this.now();
  }

  private async cacheProfiles(reader: OpenReviewAlumniReader, ids: string[]) {
    if (!ids.length) {
      return;
    }
    const checkedAt = this.now();
    const profiles = await reader.profiles(ids, checkedAt);
    if (this.closed) {
      return;
    }
    for (const [id, profile] of profiles) {
      this.db.saveProfile(id, profile);
    }
    for (const id of ids) {
      if (!profiles.has(id)) {
        this.db.saveProfile(id, { id, found: false, aliases: [id], checkedAt, history: [] });
      }
    }
  }

  private async syncMember(
    reader: OpenReviewAlumniReader,
    member: AdminBotLabMember,
    profileId: string,
  ) {
    const scan = this.scan(member) ?? { profileId, affiliations: [], papers: [] };
    try {
      const cutoff = this.now() - OPENREVIEW_REFRESH_MS;
      if (!scan.pending) {
        if ((this.db.profile(profileId)?.checkedAt ?? -Infinity) <= cutoff) {
          await this.cacheProfiles(reader, [profileId]);
        }
        if (this.closed) {
          return;
        }
        const profile = this.db.profile(profileId);
        scan.pending = {
          startedAt: this.now(),
          ...(needsVenueRefresh(scan) ? { refreshVenues: true } : {}),
          authorIndex: 0,
          authorIds: profile?.aliases ?? [profileId],
          affiliations: profile?.history ?? [],
          publicHistory: profile?.publicHistory,
          papers: [],
          retiredPaperIds: [],
        };
        this.db.saveCheckpoint(member.id, scan);
      }

      const pending = scan.pending;
      const savedPapers = new Map(scan.papers.map((paper) => [paper.id, paper]));
      const additions = new Map(pending.papers.map((paper) => [paper.id, paper]));
      // Older in-flight scans persisted a full snapshot rather than a delta.
      const retired = new Set(
        pending.retiredPaperIds ?? [...savedPapers.keys()].filter((id) => !additions.has(id)),
      );
      while (pending.authorIndex < pending.authorIds.length && this.ready()) {
        const page = await reader.papers(
          pending.authorIds[pending.authorIndex],
          pending.refreshVenues ? undefined : scan.refreshedAt,
          pending.after,
        );
        if (this.closed) {
          return;
        }
        for (const id of page.seenIds) {
          if (additions.delete(id) || savedPapers.has(id)) {
            retired.add(id);
          }
        }
        for (const paper of page.papers) {
          additions.set(paper.id, paper);
          retired.delete(paper.id);
        }
        pending.papers = [...additions.values()];
        pending.retiredPaperIds = [...retired];
        pending.after = page.next;
        if (!page.next) {
          pending.authorIndex++;
        }
        this.db.saveCheckpoint(member.id, scan);
      }
      if (pending.authorIndex < pending.authorIds.length || this.closed) {
        return;
      }

      const unchanged = scan.papers.filter(
        (paper) => !retired.has(paper.id) && !additions.has(paper.id),
      );
      const publications = [...unchanged, ...additions.values()];
      const coauthors = [
        ...new Set(publications.flatMap((publication) => publication.authorIds)),
      ].filter((id) => (this.db.profile(id)?.checkedAt ?? -Infinity) <= cutoff);
      for (let index = 0; index < coauthors.length; index += PROFILE_BATCH) {
        if (!this.ready()) {
          return;
        }
        await this.cacheProfiles(reader, coauthors.slice(index, index + PROFILE_BATCH));
      }
      if (this.closed) {
        return;
      }

      const previousRoles = new Set(scan.affiliations.map(newRoleKey));
      scan.affiliationUpdates = (scan.affiliationUpdates ?? []).filter(({ at }) => at >= cutoff);
      const observedRoles = new Map(
        pending.affiliations.map((entry) => [newRoleKey(entry), entry]),
      );
      if (scan.refreshedAt) {
        scan.affiliationUpdates.push(
          ...Array.from(observedRoles, ([key, entry]) => ({ key, entry }))
            .filter(({ key }) => !previousRoles.has(key))
            .map(({ entry }) => ({ entry, at: this.now() })),
        );
      }
      scan.refreshedAt = pending.startedAt;
      scan.affiliations =
        pending.publicHistory === false
          ? []
          : [
              ...new Map([
                ...scan.affiliations.map((entry) => [newRoleKey(entry), entry] as const),
                ...observedRoles,
              ]).values(),
            ];
      if (pending.publicHistory === false) {
        scan.affiliationUpdates = [];
      }
      // Mark venues that were still unavailable after the one-time historical pass.
      if (pending.refreshVenues) {
        for (const paper of unchanged) {
          if (paper.venue === undefined) {
            additions.set(paper.id, { ...paper, venue: null });
          }
        }
      }
      delete scan.pending;
      delete scan.retryAt;
      this.db.saveScan(member.id, scan, [...additions.values()], [...retired]);
    } catch (error) {
      if (!this.handleError(error, reader) && this.ready()) {
        scan.retryAt = this.now() + RETRY_MS;
        this.db.saveCheckpoint(member.id, scan);
      }
    }
  }

  private handleError(error: unknown, reader: OpenReviewAlumniReader) {
    if (error instanceof OpenReviewLoginError && error.credentialsRejected) {
      if (reader === this.connectedReader) {
        this.connectedReader = undefined;
      } else if (reader === this.memberConnectedReader) {
        this.memberConnectedReader = undefined;
      } else if (reader === this.configuredReader) {
        this.configuredReader = undefined;
      }
      return true;
    }
    if (this.closed || !this.ready()) {
      return false;
    }
    if (error instanceof OpenReviewLoginError) {
      this.db.deferRequests(this.now() + RETRY_MS);
    }
    console.warn(
      "adminbot: OpenReview alumni sync deferred",
      error instanceof Error ? error.message : "",
    );
    return false;
  }

  private refreshDue(scan: OpenReviewScan | undefined) {
    return (
      (scan?.retryAt ?? 0) <= this.now() &&
      (Boolean(scan?.pending) ||
        needsVenueRefresh(scan) ||
        (scan?.refreshedAt ?? -Infinity) <= this.now() - OPENREVIEW_REFRESH_MS)
    );
  }

  async sweep(only?: AdminBotLabMember) {
    const reader = this.reader;
    if (!reader || !this.ready() || !this.db.acquire(this.owner, this.now())) {
      return;
    }
    try {
      const due = (only ? [only] : this.members())
        .filter((member) => only || eligible(member))
        .flatMap((member) => {
          const id = member.openreview_id?.trim();
          return isOpenReviewProfileId(id) ? [{ member, id, scan: this.scan(member) }] : [];
        })
        .filter(({ scan }) => this.refreshDue(scan))
        .toSorted(
          (a, b) =>
            Number(Boolean(b.scan?.pending)) - Number(Boolean(a.scan?.pending)) ||
            (a.scan?.refreshedAt ?? 0) - (b.scan?.refreshedAt ?? 0),
        );
      const staleProfiles = [
        ...new Set(
          due
            .filter(
              ({ scan, id }) =>
                !scan?.pending &&
                (this.db.profile(id)?.checkedAt ?? -Infinity) <= this.now() - OPENREVIEW_REFRESH_MS,
            )
            .map(({ id }) => id),
        ),
      ];
      await this.cacheProfiles(reader, staleProfiles.slice(0, PROFILE_BATCH));
      const deadline = this.now() + 2 * 60_000;
      for (const { member, id } of due) {
        if (reader !== this.reader || !this.ready() || this.now() >= deadline) {
          break;
        }
        await this.syncMember(reader, member, id);
      }
    } catch (error) {
      if (!this.handleError(error, reader) && this.ready()) {
        this.db.deferRequests(this.now() + CHECK_MS);
      }
    } finally {
      if (!this.closed) {
        this.db.release(this.owner);
      }
    }
  }

  async export(member: AdminBotLabMember) {
    const scan = this.scan(member);
    if (this.configured && this.refreshDue(scan)) {
      if (scan?.refreshedAt) {
        return { status: "ready" as const, data: exportOpenReview(this.db, scan) };
      }
      await this.sweep(member);
    }
    if (this.closed) {
      return {
        status: "pending" as const,
        retry_at: new Date(this.now() + CHECK_MS).toISOString(),
      };
    }
    const current = this.scan(member);
    if (current?.refreshedAt) {
      return { status: "ready" as const, data: exportOpenReview(this.db, current) };
    }
    return {
      status: "pending" as const,
      retry_at: new Date(
        Math.max(this.now() + CHECK_MS, current?.retryAt ?? 0, this.db.nextRequestAt(this.now())),
      ).toISOString(),
    };
  }

  report() {
    return buildOpenReviewAlumniReport(
      this.members()
        .filter(eligible)
        .map((member) => ({ member, scan: this.scan(member) })),
      this.now() - OPENREVIEW_REFRESH_MS,
    );
  }

  rosterExport(): OpenReviewRosterExport {
    const members = this.members()
      .filter(eligible)
      .filter((member) => isOpenReviewProfileId(member.openreview_id?.trim()));
    return {
      members_with_openreview_id: members.length,
      members: members.flatMap((member) => {
        const scan = this.scan(member);
        return scan?.refreshedAt
          ? [{ member_id: member.id, name: member.name, ...exportOpenReview(this.db, scan) }]
          : [];
      }),
    };
  }
}
