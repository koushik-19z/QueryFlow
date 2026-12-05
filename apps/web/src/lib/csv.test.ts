import { describe, expect, it } from "vitest";
import { escapeCsvField, toCsv } from "./csv";

describe("escapeCsvField", () => {
  it("leaves plain text and numbers alone", () => {
    expect(escapeCsvField("Ayesha Rahman")).toBe("Ayesha Rahman");
    expect(escapeCsvField(3.75)).toBe("3.75");
    expect(escapeCsvField(true)).toBe("true");
  });

  it("writes NULL as an empty field", () => {
    expect(escapeCsvField(null)).toBe("");
    expect(escapeCsvField(undefined)).toBe("");
  });

  it("quotes commas, quotes, line breaks and outer spaces (RFC 4180)", () => {
    expect(escapeCsvField("a,b")).toBe('"a,b"');
    expect(escapeCsvField('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvField("line1\nline2")).toBe('"line1\nline2"');
    expect(escapeCsvField(" padded ")).toBe('" padded "');
  });

  it("neutralises spreadsheet formulas but keeps signed numbers", () => {
    expect(escapeCsvField("=SUM(A1:A9)")).toBe("'=SUM(A1:A9)");
    expect(escapeCsvField("@cmd")).toBe("'@cmd");
    expect(escapeCsvField("+1+2")).toBe("'+1+2");
    expect(escapeCsvField("-3.5")).toBe("-3.5");
    expect(escapeCsvField("+42")).toBe("+42");
    // A real number is never text, so it is never prefixed.
    expect(escapeCsvField(-7)).toBe("-7");
  });

  it("serialises objects as JSON", () => {
    expect(escapeCsvField({ a: 1 })).toBe('"{""a"":1}"');
  });
});

describe("toCsv", () => {
  it("writes a header row, CRLF line endings and a trailing newline", () => {
    const text = toCsv(["id", { name: "student name" }], [
      [1, "Ayesha"],
      [2, null],
    ]);
    expect(text).toBe("id,student name\r\n1,Ayesha\r\n2,\r\n");
  });

  it("pads short rows with empty fields", () => {
    expect(toCsv(["a", "b"], [[1]])).toBe("a,b\r\n1,\r\n");
  });
});
