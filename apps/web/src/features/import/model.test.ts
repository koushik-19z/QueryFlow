import { describe, expect, it } from "vitest";
import { fileExtension, IDENTIFIER, identifierProblem, looksLike, toIdentifier } from "./model";

describe("toIdentifier", () => {
  it("suggests lower snake case", () => {
    expect(toIdentifier("Student Name")).toBe("student_name");
    expect(toIdentifier("  CGPA (out of 4) ")).toBe("cgpa_out_of_4");
    expect(toIdentifier("e-mail")).toBe("e_mail");
  });

  it("never starts with a digit and never exceeds 63 characters", () => {
    expect(toIdentifier("2024 intake")).toBe("_2024_intake");
    expect(toIdentifier("x".repeat(100))).toHaveLength(63);
  });

  it("produces names the server accepts, or nothing", () => {
    for (const raw of ["Student Name", "2024 intake", "a__b", "ÄÖ"]) {
      const name = toIdentifier(raw);
      expect(name === "" || IDENTIFIER.test(name)).toBe(true);
    }
  });
});

describe("identifierProblem", () => {
  it("accepts valid names", () => {
    expect(identifierProblem("student_name", "column name")).toBeNull();
  });

  it("explains what is wrong", () => {
    expect(identifierProblem("", "table name")).toBe("Enter a table name.");
    expect(identifierProblem("1abc", "column name")).toMatch(/digit/);
    expect(identifierProblem("Student", "column name")).toMatch(/lowercase/);
    expect(identifierProblem("x".repeat(64), "column name")).toMatch(/63/);
  });
});

describe("looksLike", () => {
  it("checks sample values against the chosen type", () => {
    expect(looksLike("integer", "42")).toBe(true);
    expect(looksLike("integer", "4.2")).toBe(false);
    expect(looksLike("numeric", "-3.50")).toBe(true);
    expect(looksLike("numeric", "abc")).toBe(false);
    expect(looksLike("boolean", "Yes")).toBe(true);
    expect(looksLike("boolean", "maybe")).toBe(false);
    expect(looksLike("date", "2026-01-02")).toBe(true);
    expect(looksLike("date", "17")).toBe(false);
    expect(looksLike("text", "anything")).toBe(true);
  });
});

describe("fileExtension", () => {
  it("is lower case and includes the dot", () => {
    expect(fileExtension("Students.CSV")).toBe(".csv");
    expect(fileExtension("archive.tar.xlsx")).toBe(".xlsx");
  });
});
