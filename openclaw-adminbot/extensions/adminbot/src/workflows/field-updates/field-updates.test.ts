import { describe, expect, it } from "vitest";
import type { AdminBotLabMember, AdminBotPaperRecord } from "../../contracts/actions.js";
import { coerceFieldValue, findField } from "./catalog.js";
import { dropSubjectNoise, readParsedFieldUpdate } from "./parse.js";
import { draftFieldUpdate, driftedFields } from "./plan.js";
import { resolveMember, resolvePaper } from "./resolve.js";

const spec = (kind: "member" | "paper", name: string) => {
  const found = findField(kind, name);
  if (!found) {
    throw new Error(`no field ${name}`);
  }
  return found;
};

describe("field catalog", () => {
  it("finds fields by name, label or alias", () => {
    expect(spec("member", "github")?.field).toBe("github_url");
    expect(spec("member", "Drive folder")?.field).toBe("one_on_one_folder_url");
    expect(spec("member", "hours per week")?.field).toBe("hours_per_week");
    expect(findField("member", "privilege_level")).toBeUndefined();
    expect(findField("member", "name")).toBeUndefined();
  });

  it("coerces values or says why not", () => {
    expect(coerceFieldValue(spec("member", "status"), "set", "On Leave", "")).toEqual({
      ok: true,
      value: "on_leave",
    });
    expect(coerceFieldValue(spec("member", "joined_month"), "set", "next spring", "").ok).toBe(
      false,
    );
    expect(coerceFieldValue(spec("member", "hours_per_week"), "set", "200", 10).ok).toBe(false);
    expect(coerceFieldValue(spec("member", "do_not_contact"), "set", "yes", false)).toEqual({
      ok: true,
      value: true,
    });
    expect(coerceFieldValue(spec("member", "email"), "set", "Ada@Example.COM", "")).toEqual({
      ok: true,
      value: "ada@example.com",
    });
    expect(coerceFieldValue(spec("member", "role"), "add", "x", "").ok).toBe(false);
  });

  it("adds to and removes from lists without duplicates", () => {
    const topics = spec("member", "research_topics");
    expect(coerceFieldValue(topics, "add", "Causality, NLP", ["nlp"])).toEqual({
      ok: true,
      value: ["nlp", "Causality"],
    });
    expect(coerceFieldValue(topics, "remove", "NLP", ["nlp", "safety"])).toEqual({
      ok: true,
      value: ["safety"],
    });
  });
});

describe("draftFieldUpdate", () => {
  const ada = {
    id: "ada",
    name: "Ada Example",
    status: "active",
    research_topics: ["nlp"],
    personal_circumstances: "",
  } as Record<string, unknown>;

  it("drops no-ops and unknown fields, and masks confidential ones", () => {
    const draft = draftFieldUpdate("member", ada, [
      { field: "status", op: "set", value: "active" },
      { field: "favourite_colour", op: "set", value: "blue" },
      { field: "research_topics", op: "add", value: "causality" },
      { field: "research_topics", op: "add", value: "safety" },
      { field: "personal_circumstances", op: "set", value: "private detail" },
    ]);
    expect(draft.patch).toEqual({
      research_topics: ["nlp", "causality", "safety"],
      personal_circumstances: "private detail",
    });
    expect(draft.problems).toHaveLength(1);
    expect(draft.diff.find((row) => row.field === "personal_circumstances")).toMatchObject({
      before: "(empty)",
      after: "(hidden)",
    });
    expect(JSON.stringify(draft.diff)).not.toContain("private detail");
  });

  it("reports the consequence of a member-type change", () => {
    const draft = draftFieldUpdate("member", { ...ada, member_type: "coauthor_minor" }, [
      { field: "member type", op: "set", value: "coauthor_major" },
    ]);
    expect(draft.consequences).toHaveLength(1);
  });

  it("detects drift between plan and apply", () => {
    expect(driftedFields({ status: "active" }, { status: "active" })).toEqual([]);
    expect(driftedFields({ status: "active" }, { status: "alumni" })).toEqual(["status"]);
    expect(driftedFields({ notes: undefined }, { notes: "" })).toEqual([]);
  });
});

describe("subject resolution", () => {
  const members = [
    { id: "v1", name: "Vincent Example" },
    { id: "v2", name: "Vincent Other", preferred_name: "Vin" },
    { id: "a1", name: "Ada Example" },
  ] as AdminBotLabMember[];

  it("never guesses between two people", () => {
    expect(resolveMember(members, "Vincent")).toMatchObject({ kind: "many" });
    expect(resolveMember(members, "Vincent Ex")).toMatchObject({
      kind: "one",
      record: { id: "v1" },
    });
    expect(resolveMember(members, "Vin")).toMatchObject({ kind: "one", record: { id: "v2" } });
    expect(resolveMember(members, "Grace")).toEqual({ kind: "none" });
  });

  it("finds papers by short name or title words", () => {
    const papers = [
      { id: "p1", title: "Optimal Transport for Everything", alias: "OT" },
      { id: "p2", title: "Causal AI Scientist" },
    ] as AdminBotPaperRecord[];
    expect(resolvePaper(papers, "ot")).toMatchObject({ kind: "one", record: { id: "p1" } });
    expect(resolvePaper(papers, "causal scientist")).toMatchObject({
      kind: "one",
      record: { id: "p2" },
    });
  });
});

describe("readParsedFieldUpdate", () => {
  it("rejects an off-schema answer", () => {
    expect(() => readParsedFieldUpdate('{"subject_kind":"robot"}')).toThrow();
    expect(() =>
      readParsedFieldUpdate(
        '{"subject_kind":"member","subject":"Ada","changes":[{"field":"x","op":"delete","value":""}],"unclear":[]}',
      ),
    ).toThrow();
  });
});

describe("dropSubjectNoise", () => {
  it("drops the model's 'which record' complaints and keeps real ones", () => {
    expect(
      dropSubjectNoise([
        "The specific paper title or short name is not provided",
        "The specific paper title or alias to update is not explicitly stated in the sentence.",
        "The sentence refers to 'this' paper without providing the specific title or short name to identify the record.",
        "The exact Springer journal is not given.",
      ]),
    ).toEqual(["The exact Springer journal is not given."]);
  });
});
