import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { withCompleteProfile } from "../contracts/profile-completion.test-helpers.js";
import { createAdminBotMockService } from "./server.js";

const FIXTURE_MEMBER_PROFILE = "~Fixture_Member1";

it.each([true, false])(
  "handles member exports and admin setup guidance (API configured: %s)",
  async (configured) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "adminbot-openreview-alumni-"));
    vi.stubEnv("OPENREVIEW_USERNAME", configured ? "fixture@example.test" : undefined);
    vi.stubEnv("OPENREVIEW_PASSWORD", configured ? "fixture" : undefined);
    vi.stubEnv("ADMINBOT_OPENREVIEW_ALUMNI_TOKEN", configured ? "fixture-access-token" : undefined);
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === "/login") {
        const login = JSON.parse(String(init?.body));
        expect(login.password).toBe("fixture-openreview-password");
        if (login.id === "fixture-mfa@example.test") {
          return Response.json({
            mfaPending: true,
            mfaPendingToken: "private-upstream-challenge",
            mfaMethods: ["emailOtp"],
          });
        }
        expect(login.id).toBe("fixture-openreview@example.test");
        return Response.json({ token: "fixture-access-token" });
      }
      if (url.pathname === "/mfa/challenge" || url.pathname === "/mfa/verify") {
        const challenge = JSON.parse(String(init?.body));
        expect(challenge).toMatchObject({
          mfaPendingToken: "private-upstream-challenge",
          method: "emailOtp",
        });
        if (url.pathname === "/mfa/challenge") {
          return Response.json({});
        }
        expect(challenge.code).toBe("123456");
        return Response.json({ token: "fixture-access-token" });
      }
      const authorization = new Headers(init?.headers).get("authorization");
      if (authorization === "Bearer rejected-token") {
        return new Response(null, { status: 401 });
      }
      expect(authorization).toBe("Bearer fixture-access-token");
      switch (url.pathname) {
        case "/profiles":
          return Response.json({ profiles: [] });
        case "/profiles/search":
          const { ids } = JSON.parse(String(init?.body)) as { ids: string[] };
          expect(ids).toEqual(expect.arrayContaining([expect.stringMatching(/^~Fixture_/u)]));
          return Response.json({
            profiles: ids.map((id) => ({
              id,
              readers: ["everyone"],
              content: {
                history: [
                  {
                    institution: { name: "Fixture University" },
                    position: "Student",
                    start: 2024,
                  },
                ],
              },
            })),
          });
        default:
          expect(url.pathname).toBe("/notes");
          expect([FIXTURE_MEMBER_PROFILE, "~Fixture_Admin1"]).toContain(
            url.searchParams.get("content.authorids"),
          );
          return Response.json({ notes: [] });
      }
    });
    const mock = createAdminBotMockService({
      databasePath: path.join(directory, "test.sqlite"),
      sensitiveInfoPath: path.join(directory, "sensitive.md"),
      serviceToken: "synthetic-service-token",
      openReviewAlumniFetch: fetchImpl,
      accountApprovedEmailRunner: async () => {},
      calendarInviteRunner: async () => {},
    });
    try {
      await new Promise<void>((resolve) => mock.server.listen(0, "127.0.0.1", resolve));
      const address = mock.server.address();
      if (!address || typeof address === "string") {
        throw new Error("No test address");
      }
      const base = "http://127.0.0.1:" + address.port;
      async function login(id: string, role: "member" | "admin", openreview_id: string) {
        const email = id + "@example.test";
        const password = "synthetic-password";
        expect(
          mock.service.upsertLabMember(
            withCompleteProfile({
              id,
              name: id,
              email,
              privilege_level: role,
              openreview_id,
            }),
          ).ok,
        ).toBe(true);
        expect((await mock.auth.claim({ member_id: id, email, password })).ok).toBe(true);
        const registration = (await mock.auth.listRegistrations("pending")).find(
          (row) => row.member_id === id,
        );
        if (!registration) {
          throw new Error("No test registration");
        }
        expect((await mock.auth.approveRegistration(registration.id, "fixture-admin")).ok).toBe(
          true,
        );
        const session = await mock.auth.login({ email, password });
        if (!session.ok) {
          throw new Error("No test session");
        }
        return { Authorization: "Bearer " + session.payload.session_token };
      }
      const member = await login("fixture-member", "member", FIXTURE_MEMBER_PROFILE);
      const admin = await login("fixture-admin", "admin", "~Fixture_Admin1");
      const reportUrl = base + "/lab/openreview/report";
      const exportUrl = base + "/profile/openreview/export";
      if (!configured) {
        const adminResponse = await fetch(exportUrl, { method: "POST", headers: admin });
        expect(adminResponse.status).toBe(503);
        expect(await adminResponse.json()).toMatchObject({
          error: { message: expect.stringContaining("Connect OpenReview") },
        });
        const memberResponse = await fetch(exportUrl, { method: "POST", headers: member });
        expect(memberResponse.status).toBe(403);
        expect(fetchImpl).not.toHaveBeenCalled();

        const connect = (headers: Record<string, string>, body: Record<string, string>) =>
          fetch(base + "/lab/openreview/connect", {
            method: "POST",
            headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify(body),
          });
        expect((await connect(member, { token: "fixture-access-token" })).status).toBe(403);
        expect(fetchImpl).not.toHaveBeenCalled();
        mock.service.setPracticeAccount("fixture-admin", { enabled: true }, "fixture-admin");
        const blocked = await connect(admin, {
          email: "fixture-openreview@example.test",
          password: "fixture-password-for-practice",
        });
        expect(blocked.status).toBe(409);
        expect(await blocked.text()).not.toContain("fixture-password-for-practice");
        expect(JSON.stringify(mock.service.practiceLog("fixture-admin", 10))).not.toContain(
          "fixture-password-for-practice",
        );
        mock.service.setPracticeAccount("fixture-admin", { enabled: false }, "fixture-admin");
        expect(fetchImpl).not.toHaveBeenCalled();
        expect((await connect(admin, { token: "rejected-token" })).status).toBe(400);
        expect((await fetch(exportUrl, { method: "POST", headers: admin })).status).toBe(503);
        const memberContribution = await fetch(base + "/profile/openreview/connect", {
          method: "POST",
          headers: { ...member, "Content-Type": "application/json" },
          body: JSON.stringify({
            email: "fixture-openreview@example.test",
            password: "fixture-openreview-password",
          }),
        });
        expect(await memberContribution.json()).toEqual({ connected: true });
        await vi.waitFor(async () => {
          const exported = await fetch(base + "/lab/openreview/exports", { headers: admin });
          expect(exported.status).toBe(200);
          expect(await exported.json()).toMatchObject({
            members: expect.arrayContaining([
              expect.objectContaining({ openreview_id: FIXTURE_MEMBER_PROFILE }),
              expect.objectContaining({ openreview_id: "~Fixture_Admin1" }),
            ]),
          });
        });
        expect((await fetch(base + "/lab/openreview/exports", { headers: member })).status).toBe(
          403,
        );
        const verification = await connect(admin, {
          email: "fixture-mfa@example.test",
          password: "fixture-openreview-password",
        });
        expect(verification.status).toBe(202);
        const challenge = await verification.json();
        expect(challenge).toEqual({ verification_id: expect.any(String), method: "emailOtp" });
        const otherSession = await mock.auth.login({
          email: "fixture-admin@example.test",
          password: "synthetic-password",
        });
        if (!otherSession.ok) {
          throw new Error("No second test session");
        }
        const code = { verification_id: challenge.verification_id, code: "123456" };
        expect(
          (await connect({ Authorization: "Bearer " + otherSession.payload.session_token }, code))
            .status,
        ).toBe(410);
        expect((await connect(admin, code)).status).toBe(200);
        expect((await connect(admin, code)).status).toBe(410);
        const accepted = await connect(admin, {
          email: "fixture-openreview@example.test",
          password: "fixture-openreview-password",
        });
        expect(accepted.status).toBe(200);
        expect(await accepted.json()).toEqual({ connected: true });
        await vi.waitFor(async () => {
          const downloaded = await fetch(exportUrl, { method: "POST", headers: admin });
          expect(downloaded.status).toBe(200);
          expect(await downloaded.json()).toMatchObject({ openreview_id: "~Fixture_Admin1" });
        });
        return;
      }
      const result = await fetch(exportUrl, {
        method: "POST",
        headers: { ...admin, "Content-Type": "application/json" },
        body: JSON.stringify({ openreview_id: FIXTURE_MEMBER_PROFILE }),
      });
      expect(result.status).toBe(200);
      expect(await result.json()).toMatchObject({
        openreview_id: "~Fixture_Admin1",
        affiliations: [{ affiliation: "Fixture University", start_month: null, start_year: 2024 }],
        publications: [],
      });
      expect((await fetch(exportUrl, { method: "POST" })).status).toBe(401);
      expect((await fetch(reportUrl, { headers: member })).status).toBe(403);
      expect(
        (await fetch(reportUrl, { headers: { Authorization: "Bearer synthetic-service-token" } }))
          .status,
      ).toBe(403);
      const report = await fetch(reportUrl, { headers: admin });
      expect(report.status).toBe(200);
      expect(await report.json()).toMatchObject({
        members_with_openreview_id: 2,
        members_with_data: 1,
      });
      const rosterUrl = base + "/lab/openreview/exports";
      expect((await fetch(rosterUrl, { headers: member })).status).toBe(403);
      const rosterExport = await fetch(rosterUrl, { headers: admin });
      expect(rosterExport.status).toBe(200);
      expect(await rosterExport.json()).toMatchObject({
        members_with_openreview_id: 2,
        members: [{ member_id: "fixture-admin", openreview_id: "~Fixture_Admin1" }],
      });
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    } finally {
      mock.server.closeAllConnections();
      await new Promise<void>((resolve) => mock.server.close(() => resolve()));
      mock.close();
      vi.unstubAllEnvs();
      await rm(directory, { recursive: true, force: true });
    }
  },
);
