// The logistics request routes: what a member asks the lab for, and what the lab says back.
//
// Cut from server.ts's route table because the access rule is the same on every route and reads
// better in one place: reads are scoped to the caller unless the caller is an admin, writes to a
// request's content belong to whoever submitted it, and the status column belongs to the lab. The
// service re-checks every one of those -- what happens here decides which service call to make,
// not who is allowed to make it.
//
// Takes the resolved member rather than the router's principal union, so this file imports nothing
// from server.ts and the two cannot form a cycle.
import type { IncomingMessage, ServerResponse } from "node:http";
import { submitSignatureForm } from "../connectors/signature-form.js";
import {
  adminBotLogisticsRequestStatuses,
  type AdminBotLogisticsAttachment,
  type AdminBotLogisticsRequestInput,
  type AdminBotLogisticsRequestStatus,
} from "../contracts/actions.js";
import { adminBotIsAdminOrAbove } from "../contracts/actions.js";
import { pageOf, readAdminListPage } from "../contracts/list-page.js";
import type { AdminBotService } from "../kernel/service.js";
import { logisticsListRow } from "../workflows/logistics/list-row.js";
import {
  readLogisticsQueueQuery,
  selectLogisticsQueue,
} from "../workflows/logistics/queue-select.js";
import { MAX_REQUEST_BYTES } from "../workflows/logistics/requests.js";
import { asString, readJson, readRecord, sendJson, sendServiceResult } from "./server.http.js";

/**
 * The ceiling on a logistics POST/PUT body.
 *
 * The service's own cap is on the decoded files; this one is on the wire, so it allows for base64's
 * third and the JSON around it. A body past this is refused while it is still arriving rather than
 * buffered in full and rejected afterwards.
 */
const LOGISTICS_BODY_LIMIT_BYTES = Math.ceil(MAX_REQUEST_BYTES * 1.4);

/** Only what the routes need off the session: who is asking, and whether they speak for the lab. */
export type LogisticsRouteMember = {
  id: string;
  name?: string;
  /** The AdminBot account email, recorded in the signature form's email column. */
  email?: string;
  privilege_level: string;
};

/**
 * What to do with a `book_meeting` request the moment it is submitted.
 *
 * Injected rather than imported so this file keeps its one structural promise -- it pulls nothing
 * from server.ts, and the two cannot form a cycle. The router owns the call sheet, so the router
 * supplies the closure; a deployment with no sheet configured supplies nothing and the route
 * behaves exactly as it did before.
 */
export type MeetingRequestHook = (requestId: string) => Promise<{
  queued: boolean;
  message: string;
}>;

/**
 * Keeps a signature-form submission as a `document_signature` request, once.
 *
 * Pressing the button again for the same document (the prefilled-form path leaves the answers
 * typed, and a second press is the obvious next move) answers with the request already open
 * rather than queueing a second one for the professor to sign.
 */
function trackSignatureFormRequest(
  service: AdminBotService,
  memberId: string,
  form: { driveUrl: string; deadline: string; context: string },
): { ok: true; id: string } | { ok: false; error: string } {
  const driveUrl = form.driveUrl.trim();
  const listed = service.listLogisticsRequests(memberId);
  const open = listed.ok
    ? listed.payload.requests.find(
        (request) =>
          request.kind === "document_signature" &&
          request.document_url === driveUrl &&
          (request.status === "submitted" || request.status === "in_progress"),
      )
    : undefined;
  if (open) {
    return { ok: true, id: open.id };
  }
  const submitted = service.submitLogisticsRequest(memberId, {
    kind: "document_signature",
    document_url: driveUrl,
    signature_deadline: form.deadline.trim(),
    ...(form.context.trim() ? { description: form.context.trim() } : {}),
  });
  return submitted.ok
    ? { ok: true, id: submitted.payload.id }
    : { ok: false, error: submitted.error.message };
}

export async function handleLogisticsRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  service: AdminBotService,
  member: LogisticsRouteMember,
  onMeetingRequested?: MeetingRequestHook,
  /** The queue read's version tag, when the router could make one (routes/logistics.ts). */
  queueEtag?: string,
): Promise<void> {
  const isAdmin = adminBotIsAdminOrAbove(member.privilege_level);
  // Falls back to the id rather than sending a blank first column: a row nobody can be matched to
  // is worse than an ugly one, and an unnamed roster row is a thing to fix on the profile.
  const memberName = member.name?.trim() || member.id;
  if (req.method === "GET" && url.pathname === "/logistics/requests") {
    // The whole of the access decision, and it is one argument: an admin reads the lab's queue,
    // everyone else reads their own requests. Each row carries only what the queue draws; opening
    // one is GET /logistics/requests/:id, which the tab already does for the files.
    //
    // One page at a time, filtered and sorted before the page is cut so a search still finds a
    // request that is not on the first page. `total` is the whole filtered list, which is what the
    // queue's counts are read from -- never the length of the page.
    const page = readAdminListPage(url.searchParams);
    const query = readLogisticsQueueQuery(url.searchParams);
    if (page === "invalid" || query === "invalid") {
      sendJson(res, 400, { error: { message: "invalid logistics page" } });
      return;
    }
    const listed = service.listLogisticsRequests(isAdmin ? undefined : member.id);
    if (!listed.ok) {
      sendServiceResult(res, listed);
      return;
    }
    const { rows, ...rest } = pageOf(
      selectLogisticsQueue(listed.payload.requests, query),
      page,
      (request) => request.id,
    );
    sendJson(res, 200, { requests: rows.map(logisticsListRow), ...rest }, { etag: queueEtag });
    return;
  }
  if (req.method === "POST" && url.pathname === "/logistics/requests") {
    const body = (await readJson(req, LOGISTICS_BODY_LIMIT_BYTES)) as AdminBotLogisticsRequestInput;
    if (body.kind === "recommendation_letters" && body.drive_folder_url?.trim()) {
      const access = await service.checkDriveAccess(body.drive_folder_url);
      if (!access.ok) {
        sendServiceResult(res, access);
        return;
      }
      if (access.payload.status === "inaccessible") {
        sendJson(res, 422, { error: { message: access.payload.message } });
        return;
      }
    }
    const submitted = service.submitLogisticsRequest(member.id, body);
    // A meeting request is answered by a row on the call sheet, so it is proposed here rather than
    // waiting for somebody to remember to run the queue push. The request is saved either way:
    // this decorates the response, it never decides it.
    if (!submitted.ok || submitted.payload.kind !== "book_meeting" || !onMeetingRequested) {
      sendServiceResult(res, submitted);
      return;
    }
    const call_sheet = await onMeetingRequested(submitted.payload.id);
    // Additive: every existing field of the request is still the body of this response, so a
    // client that knows nothing about the call sheet reads it exactly as before.
    sendJson(res, submitted.status, { ...submitted.payload, call_sheet });
    return;
  }
  // The signature request, filed on the lab's Google Form on the member's behalf. It is their own
  // request to their own lab -- the same four answers they used to type into the form themselves --
  // so it is sent as they press the button rather than proposed for an admin to approve.
  if (req.method === "POST" && url.pathname === "/logistics/signature-form") {
    const body = readRecord(await readJson(req, LOGISTICS_BODY_LIMIT_BYTES));
    const result = await submitSignatureForm({
      // The roster's name, not one the browser sends: the form's first column is who is asking,
      // and it is not a field anybody should be able to answer for somebody else.
      name: memberName,
      driveUrl: asString(body.drive_url),
      deadline: asString(body.deadline),
      ...(asString(body.context) ? { context: asString(body.context) } : {}),
      // Likewise the account's email, never one the page sends: it is how the form says who asked.
      ...(member.email?.trim() ? { email: member.email.trim() } : {}),
    });
    if (!result.ok && !result.prefillUrl) {
      sendJson(res, 502, { error: { message: result.error } });
      return;
    }
    // The form's responses sheet is not something AdminBot reads, so a request that exists only
    // there never reaches the signatures queue or the professor's digest. The same answers are
    // kept here as a signature request: that record is what is listed, counted down to its
    // deadline, and marked completed. It is kept when Google wants a sign-in too -- the member
    // asked, whether or not they go on to press Submit on the form.
    const tracked = trackSignatureFormRequest(service, member.id, {
      driveUrl: asString(body.drive_url),
      deadline: asString(body.deadline),
      context: asString(body.context),
    });
    // The request is filed already, so a notice that cannot go out is reported beside it rather than
    // turned into a failed submission. Said once per request and deadline, so a second press of the
    // button for the same document does not mail the head professor again.
    const urgent = tracked.ok
      ? await service.notifyUrgentSignatureRequest(member.id, tracked.id)
      : undefined;
    const tracking = {
      ...(tracked.ok ? { request_id: tracked.id } : { tracking_error: tracked.error }),
      ...(urgent?.ok && urgent.payload.notified ? { urgent_notified: true } : {}),
      ...(urgent && !urgent.ok ? { urgent_notice_error: urgent.error.message } : {}),
    };
    if (!result.ok) {
      // Not a failure of the service or of Google: the form wants a signed-in response, which only
      // the member can give. The answer is the form with their answers in it, for them to submit.
      sendJson(res, 200, {
        submitted: false,
        sign_in_required: true,
        prefill_url: result.prefillUrl,
        ...tracking,
      });
      return;
    }
    sendJson(res, 200, { submitted: true, ...tracking });
    return;
  }
  const withdraw = /^\/logistics\/requests\/([^/]+)\/withdraw$/u.exec(url.pathname);
  if (req.method === "POST" && withdraw?.[1]) {
    sendServiceResult(
      res,
      service.withdrawLogisticsRequest(decodeURIComponent(withdraw[1]), member.id),
    );
    return;
  }
  // The requester saying their recommendation letter went in, and taking that back. Their own
  // request only: the service answers 404 for anyone else's, admins included, since an admin has
  // the status route for this and the record should say which side closed it.
  const confirmed = /^\/logistics\/requests\/([^/]+)\/confirm-submitted(\/undo)?$/u.exec(
    url.pathname,
  );
  if (req.method === "POST" && confirmed?.[1]) {
    const requestId = decodeURIComponent(confirmed[1]);
    sendServiceResult(
      res,
      confirmed[2]
        ? service.undoLetterConfirmation(requestId, member.id)
        : service.confirmLetterSubmitted(requestId, member.id),
    );
    return;
  }
  const signed = /^\/logistics\/requests\/([^/]+)\/signed$/u.exec(url.pathname);
  if (req.method === "POST" && signed?.[1]) {
    // Returning a signed document is the lab acting, and it mails the member: admin-only, and the
    // recipient is never in the body -- the service reads it off the roster.
    if (!isAdmin) {
      sendJson(res, 403, { error: { message: "insufficient privileges" } });
      return;
    }
    const body = readRecord(await readJson(req, LOGISTICS_BODY_LIMIT_BYTES));
    sendServiceResult(
      res,
      await service.fileSignedLogisticsDocument(
        decodeURIComponent(signed[1]),
        member.id,
        readSignedDocuments(body.documents),
        asString(body.resolution_note) || undefined,
      ),
    );
    return;
  }
  const status = /^\/logistics\/requests\/([^/]+)\/status$/u.exec(url.pathname);
  if (req.method === "PUT" && status?.[1]) {
    // Answering a request is the lab speaking, not the requester: admin-only, and the service
    // refuses "withdrawn" here however privileged the caller is.
    if (!isAdmin) {
      sendJson(res, 403, { error: { message: "insufficient privileges" } });
      return;
    }
    const body = readRecord(await readJson(req));
    const next = asString(body.status);
    if (!isLogisticsRequestStatus(next)) {
      sendJson(res, 400, {
        error: { message: `status must be one of ${adminBotLogisticsRequestStatuses.join(", ")}` },
      });
      return;
    }
    const note = asString(body.resolution_note);
    sendServiceResult(
      res,
      service.setLogisticsRequestStatus(
        decodeURIComponent(status[1]),
        next,
        member.id,
        note || undefined,
      ),
    );
    return;
  }
  const single = /^\/logistics\/requests\/([^/]+)$/u.exec(url.pathname);
  if (single?.[1]) {
    const requestId = decodeURIComponent(single[1]);
    if (req.method === "GET") {
      sendServiceResult(
        res,
        service.getLogisticsRequest(requestId, { member_id: member.id, is_admin: isAdmin }),
      );
      return;
    }
    if (req.method === "PUT") {
      const body = (await readJson(
        req,
        LOGISTICS_BODY_LIMIT_BYTES,
      )) as AdminBotLogisticsRequestInput;
      sendServiceResult(res, service.updateLogisticsRequest(requestId, member.id, body));
      return;
    }
    if (req.method === "DELETE") {
      // Removing a request is the lab clearing its queue, not the requester taking it back (that is
      // /withdraw): admin-only, like the status column.
      if (!isAdmin) {
        sendJson(res, 403, { error: { message: "insufficient privileges" } });
        return;
      }
      sendServiceResult(res, service.deleteLogisticsRequest(requestId, member.id));
      return;
    }
  }
  sendJson(res, 404, { error: { message: "not found" } });
}

/**
 * The uploaded files, as the service wants them.
 *
 * Shaped here rather than trusted: `size` is recomputed from the bytes downstream, so whatever the
 * client claimed for it is dropped on the way in.
 */
function readSignedDocuments(value: unknown): AdminBotLogisticsAttachment[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((entry) => {
    const record = readRecord(entry);
    const name = asString(record.name).trim();
    const data = asString(record.data_base64);
    if (!name || !data) {
      return [];
    }
    const contentType = asString(record.content_type).trim();
    return [
      {
        name,
        size: 0,
        ...(contentType ? { content_type: contentType } : {}),
        data_base64: data,
      },
    ];
  });
}

function isLogisticsRequestStatus(value: string): value is AdminBotLogisticsRequestStatus {
  return (adminBotLogisticsRequestStatuses as readonly string[]).includes(value);
}
