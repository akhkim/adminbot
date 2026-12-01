// Checks on receipts an admin uploads as approved examples, and on the returned reasons and the
// finance address they record. Server-only (it decodes base64 with Buffer).
//
// The library starts empty on purpose. An example is only useful if finance actually accepted it,
// so nothing is seeded; an admin adds real ones as they come back approved.
import {
  isReimbursementExpenseCategory,
  type ReimbursementApprovedExample,
  type ReimbursementExpenseCategory,
  type ReimbursementReturnReason,
} from "../../contracts/reimbursement-steps.js";

export const APPROVED_EXAMPLE_MAX_BYTES = 5 * 1024 * 1024;

const CONTENT_TYPES = {
  "application/pdf": [0x25, 0x50, 0x44, 0x46], // %PDF
  "image/png": [0x89, 0x50, 0x4e, 0x47],
  "image/jpeg": [0xff, 0xd8, 0xff],
} as const satisfies Record<ReimbursementApprovedExample["content_type"], readonly number[]>;

export type ApprovedExampleUpload = {
  category: ReimbursementExpenseCategory;
  title: string;
  note?: string;
  filename: string;
  content_type: ReimbursementApprovedExample["content_type"];
  bytes: Uint8Array;
};

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; error: string };

function decodeBase64(data: string): Uint8Array | undefined {
  if (!/^[A-Za-z0-9+/]*={0,2}$/u.test(data) || data.length % 4 !== 0) {
    return undefined;
  }
  return Uint8Array.from(Buffer.from(data, "base64"));
}

/**
 * Check an upload before it is stored. The declared type must match the file's first bytes:
 * a file served back to members as a PDF had better be one.
 */
export function validateApprovedExampleUpload(
  raw: unknown,
): ValidationResult<ApprovedExampleUpload> {
  if (!raw || typeof raw !== "object") {
    return { ok: false, error: "Send category, title, filename, content_type and data." };
  }
  const input = raw as Record<string, unknown>;
  if (!isReimbursementExpenseCategory(input.category)) {
    return {
      ok: false,
      error: "Pick a category: flights, hotel, transport, meals or registration.",
    };
  }
  const title = typeof input.title === "string" ? input.title.trim().slice(0, 120) : "";
  if (!title) {
    return { ok: false, error: "Give the example a title." };
  }
  const contentType = input.content_type;
  if (typeof contentType !== "string" || !(contentType in CONTENT_TYPES)) {
    return { ok: false, error: "Upload a PDF, PNG or JPEG." };
  }
  const bytes = typeof input.data === "string" ? decodeBase64(input.data) : undefined;
  if (!bytes || bytes.length === 0) {
    return { ok: false, error: "The file data is missing or not base64." };
  }
  if (bytes.length > APPROVED_EXAMPLE_MAX_BYTES) {
    return { ok: false, error: "The file is over 5 MB." };
  }
  const magic = CONTENT_TYPES[contentType as keyof typeof CONTENT_TYPES];
  if (!magic.every((byte, index) => bytes[index] === byte)) {
    return { ok: false, error: `The file is not a ${contentType.split("/")[1]!.toUpperCase()}.` };
  }
  const filename =
    (typeof input.filename === "string" ? input.filename : "")
      .split(/[\\/]/u)
      .pop()!
      .replace(/[^\w .()-]/gu, "_")
      .slice(0, 120) || "receipt";
  const note = typeof input.note === "string" ? input.note.trim().slice(0, 1_000) : "";
  return {
    ok: true,
    value: {
      category: input.category,
      title,
      ...(note ? { note } : {}),
      filename,
      content_type: contentType as ApprovedExampleUpload["content_type"],
      bytes,
    },
  };
}

export function validateReturnReason(
  raw: unknown,
): ValidationResult<Pick<ReimbursementReturnReason, "category" | "reason">> {
  const input = (raw ?? {}) as Record<string, unknown>;
  if (!isReimbursementExpenseCategory(input.category)) {
    return {
      ok: false,
      error: "Pick a category: flights, hotel, transport, meals or registration.",
    };
  }
  const reason = typeof input.reason === "string" ? input.reason.trim().slice(0, 300) : "";
  if (!reason) {
    return { ok: false, error: "Write the reason finance gave." };
  }
  return { ok: true, value: { category: input.category, reason } };
}

export function validateFinanceEmail(raw: unknown): ValidationResult<string> {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (value === "") {
    return { ok: true, value: "" };
  }
  return /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/u.test(value) && value.length <= 254
    ? { ok: true, value }
    : { ok: false, error: "That is not a single email address." };
}
