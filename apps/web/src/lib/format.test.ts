import { describe, expect, it } from "vitest";
import { formatBytes, formatCell, formatDuration, humanize, isNumericType, shortHash, splitQualifiedName, truncateText } from "./format";

describe("formatDuration", () => {
  it("picks the unit by size", () => {
    expect(formatDuration(12)).toBe("12 ms");
    expect(formatDuration(1500)).toBe("1.50 s");
    expect(formatDuration(75000)).toBe("1 min 15 s");
  });

  it("shows a dash for missing values", () => {
    expect(formatDuration(null)).toBe("-");
    expect(formatDuration(undefined)).toBe("-");
    expect(formatDuration(Number.NaN)).toBe("-");
  });
});

describe("formatBytes", () => {
  it("scales through binary units", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(2_000_000)).toBe("1.9 MB");
    expect(formatBytes(50 * 1024 * 1024)).toBe("50 MB");
  });
});

describe("splitQualifiedName", () => {
  it("defaults a bare name to public", () => {
    expect(splitQualifiedName("students")).toEqual({ schema: "public", table: "students" });
    expect(splitQualifiedName("sandbox.books")).toEqual({ schema: "sandbox", table: "books" });
  });
});

describe("text helpers", () => {
  it("humanizes machine names", () => {
    expect(humanize("sql.denied")).toBe("Sql denied");
    expect(humanize("history_replay")).toBe("History replay");
  });

  it("shortens hashes without the algorithm prefix", () => {
    expect(shortHash("sha256:1c7b9e0011223344", 8).startsWith("1c7b9e00")).toBe(true);
    expect(shortHash(null)).toBe("-");
    expect(shortHash("abc")).toBe("abc");
  });

  it("truncates only when needed", () => {
    expect(truncateText("short", 10)).toBe("short");
    expect(truncateText("a long sentence", 6)).toHaveLength(6);
  });

  it("renders grid cells", () => {
    expect(formatCell(null)).toBe("NULL");
    expect(formatCell(4)).toBe("4");
    expect(formatCell({ a: [1] })).toBe('{"a":[1]}');
  });
});

describe("isNumericType", () => {
  it("recognises PostgreSQL numeric types", () => {
    for (const type of ["integer", "int4", "numeric(3,2)", "double precision", "float8", "bigint"]) expect(isNumericType(type)).toBe(true);
    for (const type of ["text", "character varying(120)", "date", "boolean", null, undefined]) expect(isNumericType(type)).toBe(false);
  });
});
