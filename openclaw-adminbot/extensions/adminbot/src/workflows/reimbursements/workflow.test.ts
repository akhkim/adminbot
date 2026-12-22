import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ADMINBOT_REIMBURSEMENT_EVIDENCE_FLAGS } from "../../contracts/reimbursement-rules.js";
import { createAdminBotReimbursementWorkflow, evidenceFromDraft } from "./workflow.js";

// A stub for the real extraction script (which needs python-docx/openpyxl/poppler-utils):
// this only proves the TS side turns the extractor's declared images into image_url content
// parts, independent of whether those optional system dependencies are installed here.
function stubExtractScript(images: Array<{ media_type: string; data_base64: string }>): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), "adminbot-extract-stub-"));
  const script = path.join(directory, "extract-stub.py");
  writeFileSync(
    script,
    `import json, sys
print(json.dumps({"receipts": [{"name": "receipt.pdf", "text": "vendor: Example Co", "images": ${JSON.stringify(images)}}]}))
`,
  );
  return script;
}

function modelResponse(value: Record<string, unknown>): Response {
  return new Response(
    JSON.stringify({ choices: [{ message: { content: JSON.stringify(value) } }] }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function completeDraft() {
  return {
    assistant_message: "Both forms are ready for review.",
    claimant_name: "Ada Lovelace",
    claimant_email: "ada@example.com",
    claimant_address: "1 King Street, Toronto, ON",
    claimant_title: "Researcher",
    personnel_number: null,
    travel_period: "2026-07-08 to 2026-07-10",
    purpose: "Attend the lab workshop.",
    currency: "CAD",
    other_currency: null,
    trip_title: "Montreal lab workshop",
    trip_dates: "2026-07-08 to 2026-07-10",
    trip_location: "Montreal, QC",
    expenses: [
      {
        receipt_number: "1",
        date: "2026-07-08",
        description: "Train to Montreal",
        category: "rail",
        amount: 125.5,
        currency: "CAD",
        region: "canada",
        tax_region: "other_canada",
        airfare_class: null,
        includes_tip: null,
      },
    ],
  };
}

describe("AdminBot reimbursement workflow", () => {
  it("keeps intake on the loopback model and fills the draft", async () => {
    const fetchImpl = vi.fn(async () => modelResponse(completeDraft()));
    const workflow = createAdminBotReimbursementWorkflow({
      formScriptPath: "/unused.py",
      mpiScriptPath: "/unused-mpi.py",
      fetchImpl: fetchImpl as typeof fetch,
      env: { ADMINBOT_LOCAL_BASE_URL: "http://127.0.0.1:8000/v1" },
    });

    const result = await workflow.converse({ message: "The trip was for our workshop." });

    expect(result.missing_fields).toEqual([]);
    expect(result.draft).not.toHaveProperty("assistant_message");
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(String(fetchImpl.mock.calls[0]?.[0])).toBe("http://127.0.0.1:8000/v1/chat/completions");
    // A complete draft is no longer ready on its own: with no institute chosen there is no
    // ruleset to check it against, and R0.1 makes that a blocker in its own right.
    expect(result.ready).toBe(false);
    expect(result.check.verdict).toBe("do_not_submit");
    expect(result.check.blockers.map((finding) => finding.rule_id)).toEqual(["R0.1"]);
  });

  it("stays unready while a rule is outstanding, however complete the draft is", async () => {
    const draft = completeDraft();
    // Everything the forms need, and one blocker the ruleset needs: nobody has said the claim was
    // personally incurred.
    draft.evidence = {
      form_signed: true,
      business_purpose_per_item: true,
      unclaimed_sections_cleared: true,
      receipts_ordered: true,
      dcs_forms_complete: true,
      trip_end_date: "2026-09-05",
      payment_address_confirmed: true,
      institutional_email: true,
      finance_contact_available: true,
      amounts: [],
      non_reimbursable_items: [],
    };
    const workflow = createAdminBotReimbursementWorkflow({
      formScriptPath: "/unused.py",
      mpiScriptPath: "/unused-mpi.py",
      fetchImpl: vi.fn(async () => modelResponse(draft)) as typeof fetch,
    });

    const result = await workflow.converse({ message: "Ready?", funder: "DCS" });

    expect(result.missing_fields).toEqual([]);
    expect(result.ready).toBe(false);
    expect(result.check.blockers.map((finding) => finding.rule_id)).toContain("R1.9");
    // The assistant says why, rather than reporting a bare failure.
    expect(result.assistant_message).toContain("Do not submit");
  });

  it("refuses to generate a blocked package, and says which rules blocked it", async () => {
    const workflow = createAdminBotReimbursementWorkflow({
      formScriptPath: "/unused.py",
      mpiScriptPath: "/unused-mpi.py",
      fetchImpl: vi.fn(async () => modelResponse(completeDraft())) as typeof fetch,
    });

    // The gate. Complete draft, no funder, so nothing is produced -- the script is never reached,
    // which is what the unusable paths above prove.
    await expect(
      workflow.generate({ draft: completeDraft() as unknown as Record<string, unknown> }),
    ).rejects.toMatchObject({
      name: "AdminBotReimbursementBlocked",
      check: { verdict: "do_not_submit" },
    });
  });

  it("reports missing form fields without inventing them", async () => {
    const incomplete = completeDraft();
    incomplete.claimant_email = null;
    incomplete.expenses = [];
    const workflow = createAdminBotReimbursementWorkflow({
      formScriptPath: "/unused.py",
      mpiScriptPath: "/unused-mpi.py",
      fetchImpl: vi.fn(async () => modelResponse(incomplete)) as typeof fetch,
    });

    const result = await workflow.converse({ message: "Start my reimbursement." });

    expect(result.ready).toBe(false);
    expect(result.missing_fields).toEqual(["claimant_email", "expenses"]);
  });

  it("rejects uploaded data that is not actually a PDF before model use", async () => {
    const fetchImpl = vi.fn();
    const workflow = createAdminBotReimbursementWorkflow({
      formScriptPath: "/unused.py",
      mpiScriptPath: "/unused-mpi.py",
      fetchImpl: fetchImpl as typeof fetch,
    });

    await expect(
      workflow.converse({
        message: "Analyze this receipt.",
        receipts: [
          {
            name: "receipt.pdf",
            media_type: "application/pdf",
            data_base64: Buffer.from("not a pdf").toString("base64"),
          },
        ],
      }),
    ).rejects.toThrow("not a valid application/pdf file");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects receipt files that are not PDF, PNG, or JPEG", async () => {
    const fetchImpl = vi.fn();
    const workflow = createAdminBotReimbursementWorkflow({
      formScriptPath: "/unused.py",
      mpiScriptPath: "/unused-mpi.py",
      fetchImpl: fetchImpl as typeof fetch,
    });

    await expect(
      workflow.converse({
        message: "Analyze this receipt.",
        receipts: [
          {
            name: "receipt.gif",
            // @ts-expect-error deliberately outside the supported media type union
            media_type: "image/gif",
            data_base64: Buffer.from("GIF89a").toString("base64"),
          },
        ],
      }),
    ).rejects.toThrow("must be a PDF, PNG, or JPEG file");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("names the model endpoint when it is not listening", async () => {
    const workflow = createAdminBotReimbursementWorkflow({
      formScriptPath: "/unused.py",
      mpiScriptPath: "/unused-mpi.py",
      fetchImpl: vi.fn(async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch,
      env: { ADMINBOT_LOCAL_BASE_URL: "http://127.0.0.1:8000/v1" },
    });

    await expect(workflow.converse({ message: "Start my reimbursement." })).rejects.toThrow(
      "the local reimbursement model at http://127.0.0.1:8000 is unreachable",
    );
  });

  it("sends rendered PDF pages to the model as image content instead of relying on OCR text alone", async () => {
    const fetchImpl = vi.fn(async () => modelResponse(completeDraft()));
    const workflow = createAdminBotReimbursementWorkflow({
      formScriptPath: stubExtractScript([
        { media_type: "image/png", data_base64: "cGFnZS1vbmU=" },
        { media_type: "image/png", data_base64: "cGFnZS10d28=" },
      ]),
      fetchImpl: fetchImpl as typeof fetch,
    });

    await workflow.converse({
      message: "Here is my receipt.",
      receipts: [
        {
          name: "receipt.pdf",
          media_type: "application/pdf",
          data_base64: Buffer.from("%PDF-1.4\nnot a real pdf body\n").toString("base64"),
        },
      ],
    });

    const [, init] = fetchImpl.mock.calls[0] as unknown as [unknown, RequestInit];
    const body = JSON.parse(init.body as string) as {
      messages: Array<{ role: string; content: unknown }>;
    };
    const userMessage = body.messages[1];
    expect(Array.isArray(userMessage.content)).toBe(true);
    const parts = userMessage.content as Array<{
      type: string;
      text?: string;
      image_url?: { url: string };
    }>;
    expect(parts[0]?.type).toBe("text");
    expect(parts[0]?.text).toContain("vendor: Example Co");
    expect(parts.slice(1)).toEqual([
      { type: "text", text: 'Page image(s) for receipt "receipt.pdf":' },
      { type: "image_url", image_url: { url: "data:image/png;base64,cGFnZS1vbmU=" } },
      { type: "image_url", image_url: { url: "data:image/png;base64,cGFnZS10d28=" } },
    ]);
  });

  it("labels each receipt's images so amounts aren't attributed to the wrong expense", async () => {
    const fetchImpl = vi.fn(async () => modelResponse(completeDraft()));
    const directory = mkdtempSync(path.join(os.tmpdir(), "adminbot-extract-multi-stub-"));
    const script = path.join(directory, "extract-multi-stub.py");
    writeFileSync(
      script,
      `import json, sys
print(json.dumps({"receipts": [
  {"name": "hotel.pdf", "text": "", "images": [{"media_type": "image/png", "data_base64": "aG90ZWw="}]},
  {"name": "flight-1.pdf", "text": "", "images": [{"media_type": "image/png", "data_base64": "ZmxpZ2h0MQ=="}]}
]}))
`,
    );
    const workflow = createAdminBotReimbursementWorkflow({
      formScriptPath: script,
      fetchImpl: fetchImpl as typeof fetch,
    });

    await workflow.converse({
      message: "Here are my receipts.",
      receipts: [
        {
          name: "hotel.pdf",
          media_type: "application/pdf",
          data_base64: Buffer.from("%PDF-1.4\nhotel\n").toString("base64"),
        },
        {
          name: "flight-1.pdf",
          media_type: "application/pdf",
          data_base64: Buffer.from("%PDF-1.4\nflight\n").toString("base64"),
        },
      ],
    });

    const [, init] = fetchImpl.mock.calls[0] as unknown as [unknown, RequestInit];
    const body = JSON.parse(init.body as string) as {
      messages: Array<{ role: string; content: unknown }>;
    };
    const parts = body.messages[1].content as Array<{
      type: string;
      text?: string;
      image_url?: { url: string };
    }>;
    expect(parts.slice(1)).toEqual([
      { type: "text", text: 'Page image(s) for receipt "hotel.pdf":' },
      { type: "image_url", image_url: { url: "data:image/png;base64,aG90ZWw=" } },
      { type: "text", text: 'Page image(s) for receipt "flight-1.pdf":' },
      { type: "image_url", image_url: { url: "data:image/png;base64,ZmxpZ2h0MQ==" } },
    ]);
  });

  it("surfaces the prior assistant turn so the model can't silently repeat itself", async () => {
    const fetchImpl = vi.fn(async () => modelResponse(completeDraft()));
    const workflow = createAdminBotReimbursementWorkflow({
      formScriptPath: "/unused.py",
      mpiScriptPath: "/unused-mpi.py",
      fetchImpl: fetchImpl as typeof fetch,
    });

    await workflow.converse({
      message: "hi are you an LLM model",
      messages: [
        { role: "user", content: "extract the specific dates and cost from the attachments" },
        { role: "assistant", content: "Please provide the travel dates and amounts." },
      ],
      draft: { claimant_name: "Jerick Shi" },
    });

    const [, init] = fetchImpl.mock.calls[0] as unknown as [unknown, RequestInit];
    const body = JSON.parse(init.body as string) as {
      messages: Array<{ role: string; content: unknown }>;
    };
    const userParts = body.messages[1].content as Array<{ type: string; text?: string }>;
    const payload = JSON.parse(userParts[0]?.text ?? "{}") as {
      latest_message: string;
      previous_assistant_message: string | null;
    };
    expect(payload.latest_message).toBe("hi are you an LLM model");
    expect(payload.previous_assistant_message).toBe("Please provide the travel dates and amounts.");
    expect(body.messages[0].content as string).toContain("Never repeat");
  });

  it("sends an uploaded receipt photo straight to the model without going through Python", async () => {
    const fetchImpl = vi.fn(async () => modelResponse(completeDraft()));
    const workflow = createAdminBotReimbursementWorkflow({
      // No extraction script is needed for image receipts, so pointing at a
      // nonexistent script proves the image path never shells out to Python.
      formScriptPath: "/does-not-exist.py",
      fetchImpl: fetchImpl as typeof fetch,
    });

    const jpegBytes = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff]),
      Buffer.from("fake jpeg body"),
    ]);
    await workflow.converse({
      message: "Here is a photo of my taxi receipt.",
      receipts: [
        { name: "taxi.jpg", media_type: "image/jpeg", data_base64: jpegBytes.toString("base64") },
      ],
    });

    const [, init] = fetchImpl.mock.calls[0] as unknown as [unknown, RequestInit];
    const body = JSON.parse(init.body as string) as {
      messages: Array<{ role: string; content: unknown }>;
    };
    const parts = (
      body.messages[1] as {
        content: Array<{ type: string; text?: string; image_url?: { url: string } }>;
      }
    ).content;
    expect(parts.slice(1)).toEqual([
      { type: "text", text: 'Page image(s) for receipt "taxi.jpg":' },
      {
        type: "image_url",
        image_url: { url: `data:image/jpeg;base64,${jpegBytes.toString("base64")}` },
      },
    ]);
  });

  it("keeps the HTTP status when the model returns a non-JSON error body", async () => {
    const workflow = createAdminBotReimbursementWorkflow({
      formScriptPath: "/unused.py",
      mpiScriptPath: "/unused-mpi.py",
      fetchImpl: vi.fn(
        async () => new Response("<html>Bad Gateway</html>", { status: 502 }),
      ) as typeof fetch,
    });

    await expect(workflow.converse({ message: "Start my reimbursement." })).rejects.toThrow(
      "local reimbursement model HTTP 502",
    );
  });
});

describe("derived trip details", () => {
  function draftMissingDerivable(expenses: unknown[]) {
    const draft = completeDraft() as Record<string, unknown>;
    draft.currency = "";
    draft.trip_dates = "";
    draft.expenses = expenses;
    return draft;
  }

  function expense(overrides: Record<string, unknown>) {
    return { ...completeDraft().expenses[0], ...overrides };
  }

  async function converseWith(draft: Record<string, unknown>) {
    const fetchImpl = vi.fn(async () => modelResponse(draft));
    const workflow = createAdminBotReimbursementWorkflow({
      formScriptPath: stubExtractScript([]),
      fetchImpl: fetchImpl as unknown as typeof globalThis.fetch,
      env: { ADMINBOT_LOCAL_BASE_URL: "http://127.0.0.1:8000/v1" } as NodeJS.ProcessEnv,
    });
    return workflow.converse({ message: "here are my receipts" });
  }

  it("asks for DCS payout currency even when all receipts use USD", async () => {
    const draft = draftMissingDerivable([
      expense({ date: "2026-07-10", amount: 80, currency: "USD" }),
    ]);
    const workflow = createAdminBotReimbursementWorkflow({
      formScriptPath: stubExtractScript([]),
      fetchImpl: vi.fn(async () => modelResponse(draft)) as unknown as typeof globalThis.fetch,
      env: { ADMINBOT_LOCAL_BASE_URL: "http://127.0.0.1:8000/v1" } as NodeJS.ProcessEnv,
    });
    const result = await workflow.converse({ message: "Receipt attached", funder: "DCS" });
    expect(result.missing_fields).toContain("currency");
    expect(result.assistant_message).toContain("payout currency");
    expect(result.ready).toBe(false);
    await expect(workflow.generate({ draft, funder: "DCS" })).rejects.toThrow(
      /incomplete: currency/u,
    );
  });
  it("fills currency and trip dates from the receipts instead of asking for them", async () => {
    const result = await converseWith(
      draftMissingDerivable([
        expense({ date: "2026-07-10", amount: 100, currency: "CAD" }),
        expense({ date: "2026-07-08", amount: 40, currency: "CAD" }),
      ]),
    );

    expect(result.draft.currency).toBe("CAD");
    expect(result.draft.trip_dates).toBe("2026-07-08 to 2026-07-10");
    expect(result.missing_fields).not.toContain("currency");
    expect(result.missing_fields).not.toContain("trip_dates");
  });

  // The workbook is denominated in one currency, so a mixed claim takes the currency holding most
  // of the value rather than whichever receipt was uploaded first.
  it("picks the currency carrying the largest share of a mixed-currency claim", async () => {
    const result = await converseWith(
      draftMissingDerivable([
        expense({ date: "2026-07-08", amount: 30, currency: "USD" }),
        expense({ date: "2026-07-09", amount: 900, currency: "EUR" }),
        expense({ date: "2026-07-10", amount: 120, currency: "USD" }),
      ]),
    );

    expect(result.draft.currency).toBe("EUR");
  });

  it("collapses a single-day trip to one date", async () => {
    const result = await converseWith(
      draftMissingDerivable([expense({ date: "2026-07-08", amount: 20, currency: "CAD" })]),
    );

    expect(result.draft.trip_dates).toBe("2026-07-08");
  });

  // Non-ISO dates cannot be ordered reliably, so the field is left for the model rather than
  // guessed at from string sort order.
  it("leaves trip dates alone when receipt dates are not ISO", async () => {
    const result = await converseWith(
      draftMissingDerivable([expense({ date: "July 8th 2026", amount: 20, currency: "CAD" })]),
    );

    expect(result.draft.trip_dates).toBe("");
    expect(result.missing_fields).toContain("trip_dates");
  });

  it("never overrides values the model already resolved", async () => {
    const draft = draftMissingDerivable([
      expense({ date: "2026-07-08", amount: 20, currency: "USD" }),
    ]);
    draft.currency = "CAD";
    draft.trip_dates = "the second week of July";

    const result = await converseWith(draft);

    expect(result.draft.currency).toBe("CAD");
    expect(result.draft.trip_dates).toBe("the second week of July");
  });
});

describe("reimbursement evidence", () => {
  it("lets the model return evidence: the strict schema declares and requires every flag", async () => {
    const fetchImpl = vi.fn(async () => modelResponse(completeDraft()));
    const workflow = createAdminBotReimbursementWorkflow({
      formScriptPath: "/unused.py",
      fetchImpl: fetchImpl as typeof fetch,
    });
    await workflow.converse({ message: "Start my reimbursement." });

    const [, init] = fetchImpl.mock.calls[0] as unknown as [unknown, RequestInit];
    const body = JSON.parse(init.body as string) as {
      response_format: { json_schema: { schema: Record<string, unknown> } };
    };
    const schema = body.response_format.json_schema.schema as {
      required: string[];
      properties: { evidence: { required: string[]; properties: Record<string, unknown> } };
    };
    expect(schema.required).toContain("evidence");
    const evidence = schema.properties.evidence;
    for (const flag of ADMINBOT_REIMBURSEMENT_EVIDENCE_FLAGS) {
      expect(evidence.properties, flag).toHaveProperty(flag);
      expect(evidence.required, flag).toContain(flag);
    }
    // Strict mode rejects a schema whose properties and required list disagree.
    expect([...evidence.required].sort()).toEqual(Object.keys(evidence.properties).sort());
  });

  it("copies only known flags, and reads null as not established", () => {
    const evidence = evidenceFromDraft({
      funder: "DCS",
      evidence: {
        form_signed: true,
        personally_incurred: null,
        invented_flag: true,
        receipts_ordered: "yes",
        trip_end_date: "2026-08-14",
        amounts: [{ label: "Taxi", reconciled: true, date: null, note: null }],
      },
    });
    expect(evidence.form_signed).toBe(true);
    expect(evidence.personally_incurred).toBeUndefined();
    expect(evidence.receipts_ordered).toBeUndefined();
    expect(evidence).not.toHaveProperty("invented_flag");
    expect(evidence.trip_end_date).toBe("2026-08-14");
    expect(evidence.amounts).toEqual([{ label: "Taxi", reconciled: true }]);
  });
});
