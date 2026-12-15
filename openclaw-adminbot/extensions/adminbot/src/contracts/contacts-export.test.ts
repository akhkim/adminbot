import { describe, expect, it } from "vitest";
import {
  contactAddressFor,
  contactsCalendarUrl,
  contactsMailtoUrl,
  contactsExportRow,
  contactsGuestList,
  contactsOutlookCsv,
  contactsOutlookEventUrl,
  contactsRowAddress,
  contactsVcard,
} from "./contacts-export.js";

const both = {
  id: "m1",
  name: "Mina Member",
  email: "mina@cs.lab.test",
  calendar_email: "mina.personal@gmail.test",
  correspondence_email: "mina@uni.test",
};

describe("contactAddressFor", () => {
  it("leads with the Google account for calendar and the professional address for email", () => {
    expect(contactAddressFor(both, "calendar")).toBe("mina.personal@gmail.test");
    expect(contactAddressFor(both, "email")).toBe("mina@uni.test");
  });

  it("falls back to the directory address before the other purpose's address", () => {
    const directoryOnly = { id: "m2", name: "Dee", email: "dee@cs.lab.test" };
    expect(contactAddressFor(directoryOnly, "calendar")).toBe("dee@cs.lab.test");
    expect(contactAddressFor(directoryOnly, "email")).toBe("dee@cs.lab.test");
    const calendarOnly = { id: "m3", name: "Cal", calendar_email: "cal@gmail.test" };
    expect(contactAddressFor(calendarOnly, "email")).toBe("cal@gmail.test");
  });

  it("skips blanks and things that are not addresses", () => {
    const messy = {
      id: "m4",
      name: "Messy",
      calendar_email: "  ",
      email: "not an address",
      correspondence_email: " real@uni.test ",
    };
    expect(contactAddressFor(messy, "calendar")).toBe("real@uni.test");
    expect(contactsExportRow({ id: "m5", name: "Nobody", email: "n/a" })).toBeUndefined();
  });
});

describe("formatters", () => {
  const rows = [
    contactsExportRow(both)!,
    contactsExportRow({ id: "m2", name: "Dee", email: "DEE@cs.lab.test" })!,
    contactsExportRow({ id: "m6", name: "Dee twin", calendar_email: "dee@cs.lab.test" })!,
  ];

  it("builds a guest list with each address once, case-insensitively", () => {
    expect(contactsGuestList(rows, "calendar")).toBe("mina.personal@gmail.test, DEE@cs.lab.test");
    expect(contactsGuestList(rows, "email")).toBe("mina@uni.test, DEE@cs.lab.test");
  });

  it("writes a vCard with the work address first and the calendar account as a second email", () => {
    const card = contactsVcard([rows[0]], "#proj-x");
    expect(card).toContain("FN:Mina Member\r\nN:Member;Mina;;;\r\n");
    expect(card.indexOf("WORK:mina@uni.test")).toBeLessThan(
      card.indexOf("HOME:mina.personal@gmail.test"),
    );
    expect(card).toContain("CATEGORIES:#proj-x");
    expect(contactsVcard([rows[1]])).not.toContain("HOME:");
  });

  it("escapes vCard separators in names", () => {
    const card = contactsVcard([{ id: "x", name: "Smith, Jr; Bob", correspondence: "b@u.test" }]);
    expect(card).toContain("FN:Smith\\, Jr\\; Bob");
  });

  it("writes Outlook's import columns and neutralizes formula-looking cells", () => {
    const csv = contactsOutlookCsv(
      [rows[0], { id: "x", name: '=HYPERLINK("x") Evil', correspondence: "e@u.test" }],
      "Full members",
    );
    const [header, first, second] = csv.trim().split("\r\n");
    expect(header).toBe("First Name,Last Name,E-mail Address,E-mail 2 Address,Categories");
    expect(first).toBe("Mina,Member,mina@uni.test,mina.personal@gmail.test,Full members");
    expect(second?.startsWith(`"'=HYPERLINK(""x"")"`)).toBe(true);
  });
});

describe("one-click links", () => {
  it("prefills a Calendar event's guests and title", () => {
    const url = new URL(contactsCalendarUrl(["a@x.test", "b@y.test"], "#proj-x"));
    expect(url.origin + url.pathname).toBe("https://calendar.google.com/calendar/render");
    expect(url.searchParams.get("action")).toBe("TEMPLATE");
    expect(url.searchParams.get("add")).toBe("a@x.test,b@y.test");
    expect(url.searchParams.get("text")).toBe("#proj-x");
  });

  it("addresses a mailto to every recipient and encodes the subject", () => {
    expect(contactsMailtoUrl(["a@x.test", "b+lab@y.test"], "Hi & welcome")).toBe(
      "mailto:a%40x.test,b%2Blab%40y.test?subject=Hi%20%26%20welcome",
    );
  });
});

describe("choosing one address by name", () => {
  const mina = contactsExportRow(both)!;
  const dee = contactsExportRow({ id: "m2", name: "Dee", email: "dee@cs.lab.test" })!;

  it("uses the named field whatever the purpose", () => {
    expect(contactsRowAddress(mina, "calendar", "correspondence")).toBe("mina@uni.test");
    expect(contactsRowAddress(mina, "email", "calendar")).toBe("mina.personal@gmail.test");
    expect(contactsRowAddress(mina, "email", "account")).toBe("mina@cs.lab.test");
    expect(contactsRowAddress(mina, "calendar")).toBe("mina.personal@gmail.test");
  });

  it("keeps a person without that field on their best address, so nobody drops out", () => {
    expect(contactsRowAddress(dee, "calendar", "calendar")).toBe("dee@cs.lab.test");
    expect(contactsGuestList([mina, dee], "email", "account")).toBe(
      "mina@cs.lab.test, dee@cs.lab.test",
    );
  });
});

describe("Outlook event link", () => {
  it("prefills attendees and subject in Outlook on the web", () => {
    const url = new URL(contactsOutlookEventUrl(["a@x.test", "b@y.test"], "#proj-x"));
    expect(url.origin + url.pathname).toBe("https://outlook.office.com/calendar/deeplink/compose");
    expect(url.searchParams.get("to")).toBe("a@x.test,b@y.test");
    expect(url.searchParams.get("subject")).toBe("#proj-x");
  });
});
