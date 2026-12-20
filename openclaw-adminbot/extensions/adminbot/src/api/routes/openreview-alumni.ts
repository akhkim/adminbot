import { isOpenReviewProfileId } from "../../contracts/openreview-alumni.js";
import { asString, readJson, readRecord, sendJson } from "../server.http.js";
import { adminSessionOnly, isPrivileged, memberOnly } from "./guards.js";
import { firstHeaderValue } from "./origin.js";
import { get, post, type Route } from "./router.js";
import { requestIsSecure } from "./session.js";

export const openReviewAlumniRoutes: readonly Route[] = [
  post(
    "/lab/openreview/connect",
    adminSessionOnly(
      memberOnly(async ({ req, ctx, principal, res }) => {
        res.setHeader("Cache-Control", "no-store");
        if (principal.impersonator || principal.apiToken) {
          sendJson(res, 403, {
            error: { message: "Use your own AdminBot browser session to connect OpenReview." },
          });
          return;
        }
        const host = ctx.trustProxyHeaders
          ? (firstHeaderValue(req.headers["x-forwarded-host"]) ?? req.headers.host)
          : req.headers.host;
        const origin = req.headers.origin;
        const loopback =
          /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/iu.test(host ?? "") &&
          (!origin || /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/iu.test(origin)) &&
          ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "");
        if (!loopback && !requestIsSecure(req, ctx.trustProxyHeaders)) {
          sendJson(res, 403, {
            error: { message: "Use HTTPS or local AdminBot to connect OpenReview." },
          });
          return;
        }
        if (!ctx.openReviewAlumni) {
          sendJson(res, 503, {
            error: { message: "OpenReview sync requires the AdminBot database." },
          });
          return;
        }
        if (
          req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json"
        ) {
          sendJson(res, 415, {
            error: { message: "Send the OpenReview connection request as JSON." },
          });
          return;
        }
        const body = readRecord(await readJson(req, 16_384).catch(() => null));
        const connection = ctx.openReviewAlumni;
        const tokenMode = typeof body.token === "string";
        let result;
        if (tokenMode) {
          const token = asString(body.token)
            .trim()
            .replace(/^Bearer\s+/iu, "");
          if (!/^[A-Za-z0-9_.~+/-]+={0,2}$/u.test(token)) {
            sendJson(res, 400, {
              error: { message: "Enter a valid OpenReview API access token." },
            });
            return;
          }
          result = await connection.connect(token);
        } else if (typeof body.verification_id === "string") {
          const code = asString(body.code).trim();
          if (!code || code.length > 32) {
            sendJson(res, 400, { error: { message: "Enter the OpenReview verification code." } });
            return;
          }
          result = await connection.signIn(principal.session.token_hash, {
            verificationId: body.verification_id,
            code,
          });
        } else {
          const email = asString(body.email).trim();
          const password = asString(body.password);
          if (!email || !password) {
            sendJson(res, 400, { error: { message: "Enter your OpenReview email and password." } });
            return;
          }
          result = await connection.signIn(principal.session.token_hash, { email, password });
        }
        if (typeof result === "object") {
          sendJson(res, 202, result);
          return;
        }
        switch (result) {
          case "connected":
            sendJson(res, 200, { connected: true });
            return;
          case "rejected":
            sendJson(res, 400, {
              error: {
                message: tokenMode
                  ? "OpenReview rejected the token. Generate a fresh API token and try again."
                  : "OpenReview did not accept this sign-in. Check your email and password.",
              },
            });
            return;
          case "code_rejected":
            sendJson(res, 400, {
              error: { message: "OpenReview did not accept that verification code." },
            });
            return;
          case "expired":
            sendJson(res, 410, {
              error: { message: "The OpenReview verification expired. Sign in again." },
            });
            return;
          case "unsupported_verification":
            sendJson(res, 400, {
              error: {
                message:
                  "This OpenReview account requires a verification method this dialog cannot complete. Use an API token instead.",
              },
            });
            return;
          case "busy":
            sendJson(res, 409, {
              error: { message: "An OpenReview sign-in is already in progress." },
            });
            return;
          case "rate_limited":
            sendJson(res, 429, {
              error: { message: "OpenReview sync has reached its request limit. Try again later." },
            });
            return;
          default:
            sendJson(res, 503, {
              error: {
                message: "AdminBot could not verify OpenReview API access. Try again shortly.",
              },
            });
        }
      }),
    ),
  ),
  get(
    "/lab/openreview/exports",
    adminSessionOnly(
      memberOnly(({ ctx, principal, res }) => {
        if (principal.impersonator) {
          sendJson(res, 403, {
            error: { message: "Sign in as yourself to export the OpenReview roster." },
          });
          return;
        }
        if (!ctx.openReviewAlumni) {
          sendJson(res, 503, {
            error: { message: "OpenReview export requires the AdminBot database." },
          });
          return;
        }
        res.setHeader("Cache-Control", "no-store");
        sendJson(res, 200, ctx.openReviewAlumni.rosterExport());
      }),
    ),
  ),
  post(
    "/profile/openreview/export",
    memberOnly(async ({ ctx, principal, res }) => {
      if (principal.impersonator) {
        sendJson(res, 403, {
          error: { message: "Sign in as yourself to export OpenReview data." },
        });
        return;
      }
      const member = ctx.store.getLabMember(principal.member.id);
      if (!member || !isOpenReviewProfileId(member.openreview_id?.trim())) {
        sendJson(res, 400, { error: { message: "Save your OpenReview profile ID first." } });
        return;
      }
      if (!ctx.openReviewAlumni) {
        sendJson(res, 503, {
          error: { message: "OpenReview export requires the AdminBot database." },
        });
        return;
      }
      res.setHeader("Cache-Control", "no-store");
      const result = await ctx.openReviewAlumni.export(member);
      if (result.status === "ready") {
        if (ctx.store.getLabMember(member.id)?.openreview_id !== member.openreview_id) {
          sendJson(res, 409, {
            error: { message: "Your OpenReview ID changed. Click export again." },
          });
          return;
        }
        sendJson(res, 200, result.data);
      } else if (!ctx.openReviewAlumni.configured) {
        sendJson(res, 503, {
          error: {
            message: isPrivileged(principal)
              ? "Open Connect OpenReview API under OpenReview reports and sign in to connect this server."
              : "OpenReview API access is unavailable on the AdminBot server. Ask your AdminBot administrator to configure it.",
          },
        });
      } else {
        sendJson(res, 202, result);
      }
    }),
  ),
  get(
    "/lab/openreview/report",
    adminSessionOnly(
      memberOnly(({ ctx, principal, res }) => {
        if (principal.impersonator) {
          sendJson(res, 403, {
            error: { message: "Sign in as yourself to download OpenReview reports." },
          });
          return;
        }
        if (!ctx.openReviewAlumni) {
          sendJson(res, 503, {
            error: { message: "OpenReview reports require the AdminBot database." },
          });
          return;
        }
        res.setHeader("Cache-Control", "no-store");
        sendJson(res, 200, ctx.openReviewAlumni.report());
      }),
    ),
  ),
];
