import { describe, it, expect } from "vitest";
import {
  pinnedDocument,
  planAnnouncement,
  type AnnouncementPlan,
} from "../api/announcement-doc.js";
import { reconcileConference } from "./conference-drive.js";

const papers = [{ id: "one", title: "Example study", summary: "A short result." }];
function plan(second = "chen@example.org") {
  return planAnnouncement("Example 2027", papers, {
    getPaper: () =>
      ({
        authors: ["Lee", "Chen", "Diaz"],
        author_links: [
          { name: "Chen", email: second },
          { name: "Diaz", email: "other@example.org" },
          { name: "Lee", member_id: "lee" },
        ],
      }) as never,
    getLabMember: () => ({ calendar_email: "lee@example.org" }) as never,
  });
}
type Grant = { type: string; role: string; emailAddress: string };
type Entry = { id: string; name: string; parents: string[]; permissions: Grant[] };
function fixture() {
  const owner = { type: "user", role: "owner", emailAddress: "admin@example.org" };
  const root = {
    id: "root",
    name: "root",
    parents: [],
    mimeType: "application/vnd.google-apps.folder",
    permissions: [owner],
  };
  const files: Entry[] = [root];
  const namedRanges: Record<string, object> = {};
  const inserted: string[] = [];
  const writes: string[] = [];
  const call = async (url: string, body?: unknown) => {
    const u = new URL(url);
    const id = u.pathname.split("/")[4];
    const target = files.find((f) => f.id === id);
    if (body) writes.push(url);
    if (u.hostname === "docs.googleapis.com") {
      if (!body)
        return {
          revisionId: "r",
          body: { content: [{ endIndex: 2 + inserted.join("").length }] },
          namedRanges,
        };
      const update = body as {
        requests: { insertText?: { text: string }; createNamedRange?: { name: string } }[];
        writeControl: { requiredRevisionId: string };
      };
      expect(update.writeControl.requiredRevisionId).toBe("r");
      for (const r of update.requests) {
        if (r.insertText) inserted.push(r.insertText.text);
        if (r.createNamedRange) namedRanges[r.createNamedRange.name] = {};
      }
      return {};
    }
    if (u.pathname.endsWith("/permissions")) {
      expect(u.searchParams.get("sendNotificationEmail")).toBe("false");
      target!.permissions.push(body as Grant);
      return {};
    }
    if (body) {
      const item = { ...body, id: "f" + files.length, permissions: [owner] } as Entry;
      files.push(item);
      return item;
    }
    if (target) return target;
    const parent = u.searchParams.get("q")!.split("'")[1]!;
    return { files: files.filter((f) => f.parents.includes(parent)) };
  };
  const sync = (p: AnnouncementPlan) =>
    reconcileConference(p, "root", call as Parameters<typeof reconcileConference>[2]);
  return { files, inserted, writes, sync, root };
}

describe("conference announcement", () => {
  it("uses print order and rejects an ambiguous contact", () => {
    expect(plan().papers[0]?.editors).toEqual(["lee@example.org", "chen@example.org"]);
    expect(plan("lee@example.org").papers[0]?.missing).toEqual(["Chen"]);
    expect(plan("bad / data").papers[0]?.missing).toEqual(["Chen"]);
  });
  it("keeps the parent private, retries without writing and appends only new papers", async () => {
    const { sync, files, inserted, writes } = fixture();
    const p = plan();
    const url = await sync(p);
    expect(files).toHaveLength(4);
    expect(files[1]?.permissions).toHaveLength(1);
    expect(files[2]?.permissions).toHaveLength(3);
    expect(inserted[0]).toContain("1. Example study");
    expect(inserted[0]).not.toMatch(/spotlight|poster|@example/i);
    writes.length = 0;
    expect(await sync(p)).toBe(url);
    expect(writes).toEqual([]);
    p.papers.push({
      ...p.papers[0]!,
      title: "Second",
      id: "two",
      authors: ["Diaz"],
      editors: ["other@example.org"],
    });
    await sync(p);
    expect(inserted[1]).toContain("2. Second");
    expect(inserted[1]).not.toContain("Example study");
    expect(files[3]?.permissions.map((g) => g.emailAddress)).not.toContain("other@example.org");
    expect(files[4]?.permissions.map((g) => g.emailAddress)).toEqual([
      "admin@example.org",
      "other@example.org",
    ]);
    expect(files[2]?.permissions).toHaveLength(4);
  });
  it("stops on broad parent access or a changed audience", async () => {
    const { sync, root, writes } = fixture();
    root.permissions.push({ type: "anyone", role: "reader", emailAddress: "" });
    await expect(sync(plan())).rejects.toThrow();
    expect(writes).toEqual([]);
    root.permissions.pop();
    await sync(plan());
    writes.length = 0;
    await expect(sync(plan("new@example.org"))).rejects.toThrow();
    expect(writes).toEqual([]);
  });
});

it("opens an existing manual document without accepting arbitrary destinations", () => {
  expect(
    pinnedDocument("Example 2027", JSON.stringify({ "example 2027": "synthetic_document_id" })),
  ).toBe("https://docs.google.com/document/d/synthetic_document_id/edit");
  expect(() =>
    pinnedDocument("Example", JSON.stringify({ Example: "https://example.org" })),
  ).toThrow();
  expect(pinnedDocument("Other", "{}")).toBeUndefined();
});
