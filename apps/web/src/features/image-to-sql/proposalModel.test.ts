import { describe, expect, it } from "vitest";
import type { ProposalBody } from "@/lib/api/types";
import { buildType, confidenceLevel, parseType, relationshipReference, removeEntity, renameEntity, updateAttribute } from "./proposalModel";

function library(): ProposalBody {
  return {
    source_type: "erd",
    warnings: [],
    task_text: null,
    sample_rows: null,
    entities: [
      {
        name: "authors",
        confidence: 0.9,
        attributes: [
          { name: "author_id", type_hint: "integer", key: "primary", nullable: false, confidence: 0.9, references: null },
          { name: "name", type_hint: "varchar(120)", key: null, nullable: false, confidence: 0.9, references: null },
        ],
      },
      {
        name: "books",
        confidence: 0.9,
        attributes: [
          { name: "book_id", type_hint: "integer", key: "primary", nullable: false, confidence: 0.9, references: null },
          { name: "author_id", type_hint: "integer", key: "foreign", nullable: false, confidence: 0.9, references: null },
        ],
      },
    ],
    relationships: [{ from_entity: "authors", to_entity: "books", from_attribute: "author_id", to_attribute: "author_id", cardinality: "one_to_many", confidence: 0.9 }],
  };
}

describe("relationshipReference", () => {
  it("finds the column a relationship gives to a foreign key without an explicit reference", () => {
    expect(relationshipReference(library(), "books", "author_id")).toEqual({ entity: "authors", attribute: "author_id" });
  });

  it("handles many_to_one, where the child is the from side", () => {
    const body = library();
    body.relationships = [{ from_entity: "books", to_entity: "authors", from_attribute: "author_id", to_attribute: "author_id", cardinality: "many_to_one", confidence: 1 }];
    expect(relationshipReference(body, "books", "author_id")).toEqual({ entity: "authors", attribute: "author_id" });
  });

  it("infers missing columns the way the server does", () => {
    const body = library();
    body.relationships = [{ from_entity: "authors", to_entity: "books", from_attribute: null, to_attribute: null, cardinality: "one_to_many", confidence: 1 }];
    // parent column = the single primary key; child column = the column with the same name
    expect(relationshipReference(body, "books", "author_id")).toEqual({ entity: "authors", attribute: "author_id" });
    body.entities[1].attributes[1].name = "written_by";
    // no same-named column: the only unreferenced foreign-key column is used
    expect(relationshipReference(body, "books", "written_by")).toEqual({ entity: "authors", attribute: "author_id" });
  });

  it("returns null when no relationship covers the column", () => {
    const body = library();
    expect(relationshipReference(body, "books", "book_id")).toBeNull();
    expect(relationshipReference(body, "authors", "author_id")).toBeNull();
    body.relationships[0].cardinality = "many_to_many";
    expect(relationshipReference(body, "books", "author_id")).toBeNull();
    body.relationships = [];
    expect(relationshipReference(body, "books", "author_id")).toBeNull();
  });
});

describe("type hints", () => {
  it("parses and rebuilds types", () => {
    expect(parseType("VARCHAR( 120 )")).toEqual({ base: "varchar", args: "120" });
    expect(parseType("double  precision")).toEqual({ base: "double precision", args: "" });
    expect(buildType("varchar", "")).toBe("varchar(255)");
    expect(buildType("numeric", "10,2")).toBe("numeric(10,2)");
    expect(buildType("numeric", "x")).toBe("numeric");
    expect(buildType("integer", "9")).toBe("integer");
  });
});

describe("editing keeps references consistent", () => {
  it("renaming a table follows relationships and references", () => {
    const body = library();
    body.entities[1].attributes[1].references = { entity: "authors", attribute: "author_id" };
    const next = renameEntity(body, 0, "writers");
    expect(next.entities[0].name).toBe("writers");
    expect(next.entities[1].attributes[1].references).toEqual({ entity: "writers", attribute: "author_id" });
    expect(next.relationships[0].from_entity).toBe("writers");
  });

  it("renaming a column follows relationships", () => {
    const next = updateAttribute(library(), 0, 0, { name: "id" });
    expect(next.relationships[0].from_attribute).toBe("id");
    expect(next.entities[0].attributes[0].confidence).toBe(1);
  });

  it("removing a table drops its relationships and dangling foreign keys", () => {
    const body = library();
    body.entities[1].attributes[1].references = { entity: "authors", attribute: "author_id" };
    const next = removeEntity(body, 0);
    expect(next.entities.map((e) => e.name)).toEqual(["books"]);
    expect(next.relationships).toEqual([]);
    expect(next.entities[0].attributes[1]).toMatchObject({ key: null, references: null });
  });
});

describe("confidenceLevel", () => {
  it("maps raw scores to plain words around the review threshold", () => {
    expect(confidenceLevel(0.95, 0.7)).toBe("high");
    expect(confidenceLevel(0.85, 0.7)).toBe("high");
    expect(confidenceLevel(0.8, 0.7)).toBe("medium");
    expect(confidenceLevel(0.7, 0.7)).toBe("medium");
    expect(confidenceLevel(0.69, 0.7)).toBe("low");
    expect(confidenceLevel(Number.NaN, 0.7)).toBe("low");
    // A threshold above the "high" line leaves no medium band.
    expect(confidenceLevel(0.9, 0.9)).toBe("high");
    expect(confidenceLevel(0.89, 0.9)).toBe("low");
  });
});
