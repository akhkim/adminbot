// Shared shapes for the PaperMentor lab checks.

/**
 * `fail` breaks a lab rule and should be fixed before the paper goes out; `suggestion` is advice
 * the authors may decline (a figure placement, a table size).
 */
export type LabCheckSeverity = "fail" | "suggestion";

export type LabCheckFinding = {
  /** Stable id, e.g. `ack.nserc` or `header.claims_acceptance`. */
  id: string;
  severity: LabCheckSeverity;
  title: string;
  detail: string;
  /** Exact LaTeX to paste, when the fix is known. */
  replacement?: string;
};
