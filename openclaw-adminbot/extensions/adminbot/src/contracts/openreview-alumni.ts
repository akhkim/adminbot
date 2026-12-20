export type OpenReviewAffiliation = {
  start_month: string | null;
  end_month: string | null;
  start_year: number | null;
  end_year: number | null;
  affiliation: string;
  position: string;
};

export type OpenReviewPublication = {
  year: number;
  publication_title: string;
  venue: string | null;
  collaborators_affiliations: string[];
  url: string;
};

export type OpenReviewExport = {
  openreview_id: string;
  refreshed_at: string | null;
  affiliations: OpenReviewAffiliation[];
  publications: OpenReviewPublication[];
};

export type OpenReviewRosterExport = {
  members_with_openreview_id: number;
  members: (OpenReviewExport & { member_id: string; name: string })[];
};

export type OpenReviewVerificationMethod = "totp" | "emailOtp";

export type OpenReviewConnectionResponse =
  | { connected: true }
  | { verification_id: string; method: OpenReviewVerificationMethod };

export type OpenReviewAlumniReport = {
  since: string;
  members_with_data: number;
  members_with_openreview_id: number;
  newsletter: string;
  groups: {
    alumnus: string;
    members: string[];
    shared_topics: string[];
  }[];
};

export function isOpenReviewProfileId(value: unknown): value is string {
  return typeof value === "string" && /^~\p{L}[\p{L}\p{N}_.-]*[0-9]$/u.test(value);
}
