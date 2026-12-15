import { describe, expect, it } from "vitest";
import {
  checkOneOnOneFolder,
  oneOnOneFolderName,
  oneOnOneFolderNameAccepted,
  oneOnOneFolderNudgeText,
} from "./one-on-one-folder.js";

const URL = "https://drive.google.com/drive/folders/1FoLdErAbCdEfGhIjKlMnOp";
const PI = "pi@example.test";

function check(read: Parameters<typeof checkOneOnOneFolder>[0]["read"], url = URL) {
  return checkOneOnOneFolder({
    url,
    memberName: "Andrew Kim",
    ownerFirstName: "Pat",
    ownerEmails: [PI, "Pat.Alt@Example.test"],
    read,
  });
}

describe("oneOnOneFolderName", () => {
  it("joins the first two name parts after the head professor's first name", () => {
    expect(oneOnOneFolderName("Andrew Kim", "Pat")).toBe("Pat-AndrewKim");
    expect(oneOnOneFolderName("  Maria  Garcia Lopez ", "Pat")).toBe("Pat-MariaGarcia");
    expect(oneOnOneFolderName("Cher", "Pat")).toBe("Pat-Cher");
  });

  it("leaves a bracketed nickname out", () => {
    expect(oneOnOneFolderName("Yenshan (Lily) Chen", "Pat")).toBe("Pat-YenshanChen");
  });

  it("refuses a blank name", () => {
    expect(() => oneOnOneFolderName(" ", "Pat")).toThrow();
    expect(() => oneOnOneFolderName("Andrew Kim", "")).toThrow();
  });
});

describe("oneOnOneFolderNameAccepted", () => {
  it("accepts the first name, last name, both or the full name, in any case or spacing", () => {
    for (const name of [
      "Pat-AndrewKim",
      "Pat-Andrew",
      "Pat-Kim",
      "pat-andrewkim",
      "Pat - Andrew Kim",
      "Pat_Andrew_Kim",
      "PatKim",
    ]) {
      expect(oneOnOneFolderNameAccepted(name, "Andrew Kim", "Pat"), name).toBe(true);
    }
    expect(oneOnOneFolderNameAccepted("Pat-MariaGarciaLopez", "Maria Garcia Lopez", "Pat")).toBe(
      true,
    );
    expect(oneOnOneFolderNameAccepted("Pat-Lopez", "Maria Garcia Lopez", "Pat")).toBe(true);
  });

  it("accepts a middle name, alone or with the last name", () => {
    expect(oneOnOneFolderNameAccepted("Pat-Garcia", "Maria Garcia Lopez", "Pat")).toBe(true);
    expect(oneOnOneFolderNameAccepted("Pat-GarciaLopez", "Maria Garcia Lopez", "Pat")).toBe(true);
    expect(oneOnOneFolderNameAccepted("Pat-Robin", "Alex Robin Sam Lee", "Pat")).toBe(true);
  });

  it("accepts the member's name before the professor's", () => {
    for (const name of ["Kim-Pat", "Andrew-Pat", "AndrewKim-Pat", "andrew kim pat"]) {
      expect(oneOnOneFolderNameAccepted(name, "Andrew Kim", "Pat"), name).toBe(true);
    }
  });

  it("accepts a bracketed nickname and ignores accents", () => {
    expect(oneOnOneFolderNameAccepted("Pat-Lily", "Yenshan (Lily) Chen", "Pat")).toBe(true);
    expect(oneOnOneFolderNameAccepted("Pat-LilyChen", "Yenshan (Lily) Chen", "Pat")).toBe(true);
    expect(oneOnOneFolderNameAccepted("Pat-YenshanChen", "Yenshan (Lily) Chen", "Pat")).toBe(true);
    expect(oneOnOneFolderNameAccepted("Pat-Jose", "José Núñez", "Pat")).toBe(true);
  });

  it("rejects a name without the professor, or with someone else's name", () => {
    for (const name of [
      "Andrew Kim",
      "Pat",
      "Pat-Andy",
      "Pat-AndrewKim notes",
      "my 1:1 notes",
      "",
    ]) {
      expect(oneOnOneFolderNameAccepted(name, "Andrew Kim", "Pat"), name).toBe(false);
    }
  });
});

describe("checkOneOnOneFolder", () => {
  it("passes a correctly named folder the head professor can edit", () => {
    for (const role of ["writer", "owner", "organizer", "fileOrganizer"]) {
      const verdict = check({
        status: "found",
        name: "Pat-AndrewKim",
        permissions: [{ type: "user", role, emailAddress: PI }],
      });
      expect(verdict).toMatchObject({ nameOk: true, editAccessOk: true, readable: true });
    }
  });

  it("matches the professor's other address in any case", () => {
    const verdict = check({
      status: "found",
      name: "Pat-AndrewKim",
      permissions: [{ type: "user", role: "writer", emailAddress: "pat.alt@example.test" }],
    });
    expect(verdict.editAccessOk).toBe(true);
  });

  it("leaves a folder named with just the first or last name alone", () => {
    for (const name of ["Pat-Andrew", "Pat-Kim", "pat andrew kim"]) {
      const verdict = check({
        status: "found",
        name,
        permissions: [{ type: "user", role: "writer", emailAddress: PI }],
      });
      expect(verdict.nameOk, name).toBe(true);
    }
  });

  it("flags a wrong name and says what it should be", () => {
    const verdict = check({
      status: "found",
      name: "my 1:1 notes",
      permissions: [{ type: "user", role: "writer", emailAddress: PI }],
    });
    expect(verdict).toMatchObject({
      nameOk: false,
      expectedName: "Pat-AndrewKim",
      currentName: "my 1:1 notes",
      editAccessOk: true,
    });
    expect(verdict.nameReason).toContain('"Pat-AndrewKim"');
  });

  it("does not count commenter, reader or an open link as edit access", () => {
    for (const permissions of [
      [{ type: "user", role: "commenter", emailAddress: PI }],
      [{ type: "user", role: "reader", emailAddress: PI }],
      [{ type: "anyone", role: "writer" }],
      [{ type: "user", role: "writer", emailAddress: "someone@example.test" }],
      [],
    ]) {
      const verdict = check({ status: "found", name: "Pat-AndrewKim", permissions });
      expect(verdict.editAccessOk).toBe(false);
      expect(verdict.nameOk).toBe(true);
    }
  });

  it("never passes a folder whose sharing could not be listed", () => {
    const verdict = check({
      status: "found",
      name: "Pat-AndrewKim",
      permissionsError: "403 insufficientFilePermissions",
    });
    expect(verdict.editAccessOk).toBe(false);
    expect(verdict.editAccessReason).toContain("403");
  });

  it("treats a missing or unreadable folder as an access problem", () => {
    for (const read of [
      { status: "missing" } as const,
      { status: "unreadable", reason: "gog failed" } as const,
    ]) {
      const verdict = check(read);
      expect(verdict).toMatchObject({
        blank: false,
        readable: false,
        nameOk: false,
        editAccessOk: false,
        folderId: "1FoLdErAbCdEfGhIjKlMnOp",
      });
    }
  });

  it("handles a blank or unparseable link", () => {
    expect(check(undefined, "  ")).toMatchObject({ blank: true, editAccessOk: false });
    const bad = check(undefined, "https://example.test/not-drive");
    expect(bad).toMatchObject({ blank: false, editAccessOk: false, readable: false });
    expect(bad.folderId).toBeUndefined();
  });
});

describe("oneOnOneFolderNudgeText", () => {
  it("asks for both fixes, names Editor access and links the folder", () => {
    const verdict = check({
      status: "found",
      name: "notes",
      permissions: [{ type: "user", role: "reader", emailAddress: PI }],
    });
    const text = oneOnOneFolderNudgeText({
      memberName: "Andrew Kim",
      ownerFirstName: "Pat",
      ownerEmail: PI,
      url: URL,
      verdict,
      askRename: true,
    });
    expect(text.subject).toBe("Your 1:1 folder with Pat");
    expect(text.message).toBe(
      [
        "Hi Andrew,",
        "",
        "Your 1:1 folder with Pat needs a quick fix:",
        '- Rename the folder to "Pat-AndrewKim".',
        `- Share the folder with Pat (${PI}) and give Pat "Editor" access.`,
        "",
        `Folder: ${URL}`,
      ].join("\n"),
    );
  });

  it("leaves the rename out once AdminBot has fixed the name", () => {
    const verdict = check({ status: "found", name: "Pat-AndrewKim", permissions: [] });
    const text = oneOnOneFolderNudgeText({
      memberName: "Andrew Kim",
      ownerFirstName: "Pat",
      url: URL,
      verdict,
      askRename: false,
    });
    expect(text.message).not.toContain("Rename");
    expect(text.message).toContain('give Pat "Editor" access');
  });
});
