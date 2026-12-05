// Pure helpers for editing a schema proposal (ProposalBody) in the browser. The server re-normalises
// identifiers and types on save and is the only authority on what DDL is generated.
import type { Cardinality, ImageSourceType, ProposalAttribute, ProposalBody, ProposalEntity, ProposalRelationship } from "@/lib/api/types";
import type { DiagramLink, DiagramTable } from "../erd/model";

/** Base type names the server accepts (API.md 3.14). */
export const BASE_TYPES = ["integer", "bigint", "smallint", "numeric", "varchar", "text", "boolean", "date", "timestamp", "timestamptz", "real", "double precision", "uuid"] as const;

export const CARDINALITIES: { value: Cardinality; label: string; short: string }[] = [
  { value: "one_to_many", label: "one to many", short: "1 : N" },
  { value: "many_to_one", label: "many to one", short: "N : 1" },
  { value: "one_to_one", label: "one to one", short: "1 : 1" },
  { value: "many_to_many", label: "many to many", short: "N : M" },
];

export const SOURCE_TYPE_LABEL: Record<ImageSourceType, string> = {
  erd: "ER diagram",
  table_screenshot: "Table screenshot",
  sql_task: "Written SQL task",
  handwritten: "Handwritten sketch",
  unknown: "Not sure what it is",
};

export interface ParsedType {
  base: string;
  args: string;
}

export function parseType(hint: string): ParsedType {
  const match = /^\s*([a-zA-Z_ ]+?)\s*(?:\(\s*([^)]*?)\s*\))?\s*$/.exec(hint ?? "");
  if (!match) return { base: hint ?? "text", args: "" };
  return { base: match[1].toLowerCase().replace(/\s+/g, " "), args: (match[2] ?? "").replace(/\s+/g, "") };
}

export function buildType(base: string, args: string): string {
  const clean = args.replace(/\s+/g, "");
  if (base === "varchar") return /^\d+$/.test(clean) ? `varchar(${clean})` : "varchar(255)";
  if (base === "numeric") return /^\d+(,\d+)?$/.test(clean) ? `numeric(${clean})` : "numeric";
  return base;
}

export function percent(value: number): string {
  return `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%`;
}

export type ConfidenceLevel = "high" | "medium" | "low";

/** Values at or above this are "High". Between the review threshold and this: "Medium". Below the threshold: "Low". */
export const HIGH_CONFIDENCE = 0.85;

/** Turns a raw 0..1 score into the word shown to people ("How sure we are"). */
export function confidenceLevel(value: number, threshold: number): ConfidenceLevel {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
  if (clamped < threshold) return "low";
  return clamped >= Math.max(HIGH_CONFIDENCE, threshold) ? "high" : "medium";
}

export const CONFIDENCE_LABEL: Record<ConfidenceLevel, string> = { high: "High", medium: "Medium", low: "Low" };

function sameName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

export function newAttribute(existing: ProposalAttribute[]): ProposalAttribute {
  let index = existing.length + 1;
  let name = `column_${index}`;
  while (existing.some((a) => sameName(a.name, name))) name = `column_${++index}`;
  return { name, type_hint: "text", key: null, nullable: true, confidence: 1, references: null };
}

export function newEntity(existing: ProposalEntity[]): ProposalEntity {
  let index = existing.length + 1;
  let name = `table_${index}`;
  while (existing.some((e) => sameName(e.name, name))) name = `table_${++index}`;
  return { name, confidence: 1, attributes: [{ name: "id", type_hint: "integer", key: "primary", nullable: false, confidence: 1, references: null }] };
}

function mapEntity(body: ProposalBody, index: number, change: (entity: ProposalEntity) => ProposalEntity): ProposalBody {
  return { ...body, entities: body.entities.map((entity, i) => (i === index ? change(entity) : entity)) };
}

/** Renames a table and keeps relationships / foreign-key references pointing at it. */
export function renameEntity(body: ProposalBody, index: number, name: string): ProposalBody {
  const old = body.entities[index]?.name ?? "";
  // While two tables share a name, references cannot be attributed safely; leave them alone.
  const ambiguous = body.entities.some((entity, i) => i !== index && entity.name === old);
  const follow = (value: string) => (!ambiguous && value === old ? name : value);
  return {
    ...body,
    entities: body.entities.map((entity, i) => ({
      ...entity,
      name: i === index ? name : entity.name,
      confidence: i === index ? 1 : entity.confidence,
      attributes: entity.attributes.map((attribute) => (attribute.references ? { ...attribute, references: { ...attribute.references, entity: follow(attribute.references.entity) } } : attribute)),
    })),
    relationships: body.relationships.map((rel) => ({ ...rel, from_entity: follow(rel.from_entity), to_entity: follow(rel.to_entity) })),
  };
}

export function removeEntity(body: ProposalBody, index: number): ProposalBody {
  const name = body.entities[index]?.name ?? "";
  const stillExists = body.entities.some((entity, i) => i !== index && entity.name === name);
  return {
    ...body,
    entities: body.entities
      .filter((_, i) => i !== index)
      .map((entity) => ({
        ...entity,
        attributes: entity.attributes.map((attribute) =>
          !stillExists && attribute.references?.entity === name ? { ...attribute, references: null, key: attribute.key === "foreign" ? null : attribute.key } : attribute,
        ),
      })),
    relationships: stillExists ? body.relationships : body.relationships.filter((rel) => rel.from_entity !== name && rel.to_entity !== name),
  };
}

export function updateAttribute(body: ProposalBody, entityIndex: number, attributeIndex: number, patch: Partial<ProposalAttribute>): ProposalBody {
  const entity = body.entities[entityIndex];
  const before = entity?.attributes[attributeIndex];
  if (!entity || !before) return body;
  let next: ProposalAttribute = { ...before, ...patch, confidence: 1 };
  if (next.key === "primary") next = { ...next, nullable: false };
  if (next.key !== "foreign") next = { ...next, references: null };
  let result = mapEntity(body, entityIndex, (e) => ({ ...e, attributes: e.attributes.map((a, i) => (i === attributeIndex ? next : a)) }));

  if (patch.name !== undefined && patch.name !== before.name) {
    const ambiguous = entity.attributes.some((a, i) => i !== attributeIndex && a.name === before.name);
    if (!ambiguous) {
      result = {
        ...result,
        entities: result.entities.map((e) => ({
          ...e,
          attributes: e.attributes.map((a) =>
            a.references && a.references.entity === entity.name && a.references.attribute === before.name ? { ...a, references: { ...a.references, attribute: next.name } } : a,
          ),
        })),
        relationships: result.relationships.map((rel) => ({
          ...rel,
          from_attribute: rel.from_entity === entity.name && rel.from_attribute === before.name ? next.name : rel.from_attribute,
          to_attribute: rel.to_entity === entity.name && rel.to_attribute === before.name ? next.name : rel.to_attribute,
        })),
      };
    }
  }
  return result;
}

export function removeAttribute(body: ProposalBody, entityIndex: number, attributeIndex: number): ProposalBody {
  const entity = body.entities[entityIndex];
  const removed = entity?.attributes[attributeIndex];
  if (!entity || !removed) return body;
  const result = mapEntity(body, entityIndex, (e) => ({ ...e, attributes: e.attributes.filter((_, i) => i !== attributeIndex) }));
  return {
    ...result,
    entities: result.entities.map((e) => ({
      ...e,
      attributes: e.attributes.map((a) =>
        a.references && a.references.entity === entity.name && a.references.attribute === removed.name ? { ...a, references: null, key: a.key === "foreign" ? null : a.key } : a,
      ),
    })),
    relationships: result.relationships.map((rel) => ({
      ...rel,
      from_attribute: rel.from_entity === entity.name && rel.from_attribute === removed.name ? null : rel.from_attribute,
      to_attribute: rel.to_entity === entity.name && rel.to_attribute === removed.name ? null : rel.to_attribute,
    })),
  };
}

export function addAttribute(body: ProposalBody, entityIndex: number): ProposalBody {
  return mapEntity(body, entityIndex, (e) => ({ ...e, attributes: [...e.attributes, newAttribute(e.attributes)] }));
}

export function confirmEntity(body: ProposalBody, entityIndex: number): ProposalBody {
  return mapEntity(body, entityIndex, (e) => ({ ...e, confidence: 1, attributes: e.attributes.map((a) => ({ ...a, confidence: 1 })) }));
}

export function newRelationship(body: ProposalBody): ProposalRelationship | null {
  const [first, second] = body.entities;
  if (!first) return null;
  const parent = first;
  const child = second ?? first;
  const parentKey = parent.attributes.find((a) => a.key === "primary")?.name ?? null;
  const childKey = child.attributes.find((a) => a.key === "foreign" && a.references?.entity === parent.name)?.name ?? null;
  return { from_entity: parent.name, to_entity: child.name, from_attribute: parentKey, to_attribute: childKey, cardinality: "one_to_many", confidence: 1 };
}

/**
 * The column a foreign-key attribute WITHOUT an explicit reference will point at because a relationship
 * links the two tables. Mirrors the server's DDL generator (services/images/ddl.py): explicit references
 * win; otherwise the relationship's columns are used, the parent column defaults to a single-column
 * primary key, and the child column defaults to a column with the same name or the only unreferenced
 * foreign-key column.
 */
export function relationshipReference(body: ProposalBody, entityName: string, attributeName: string): { entity: string; attribute: string } | null {
  const byName = new Map(body.entities.map((entity) => [entity.name, entity] as const));
  for (const rel of body.relationships) {
    if (rel.cardinality === "many_to_many") continue;
    const childIsFrom = rel.cardinality === "many_to_one";
    const childName = childIsFrom ? rel.from_entity : rel.to_entity;
    const parentName = childIsFrom ? rel.to_entity : rel.from_entity;
    if (childName !== entityName) continue;
    const child = byName.get(childName);
    const parent = byName.get(parentName);
    if (!child || !parent) continue;
    let childColumn = childIsFrom ? rel.from_attribute : rel.to_attribute;
    let parentColumn = childIsFrom ? rel.to_attribute : rel.from_attribute;
    if (!parentColumn) {
      const keys = parent.attributes.filter((a) => a.key === "primary");
      parentColumn = keys.length === 1 ? keys[0].name : null;
    }
    if (!childColumn && parentColumn) {
      if (childName !== parentName && child.attributes.some((a) => a.name === parentColumn)) childColumn = parentColumn;
      else {
        const marked = child.attributes.filter((a) => a.key === "foreign" && !a.references);
        childColumn = marked.length === 1 ? marked[0].name : null;
      }
    }
    if (childColumn === attributeName && parentColumn && parent.attributes.some((a) => a.name === parentColumn)) return { entity: parentName, attribute: parentColumn };
  }
  return null;
}

export interface ProposalIssues {
  messages: string[];
  entityNames: Set<number>;
  /** "entityIndex:attributeIndex" */
  attributeNames: Set<string>;
}

/** Client-side pre-checks that mirror the server's 422 rules, so mistakes surface before saving. */
export function findIssues(body: ProposalBody): ProposalIssues {
  const messages: string[] = [];
  const entityNames = new Set<number>();
  const attributeNames = new Set<string>();
  if (body.entities.length > 30) messages.push("A design can have at most 30 tables.");
  const seen = new Map<string, number>();
  body.entities.forEach((entity, ei) => {
    const key = entity.name.trim().toLowerCase();
    if (!key) {
      entityNames.add(ei);
      messages.push(`Table ${ei + 1} has no name.`);
    } else if (seen.has(key)) {
      entityNames.add(ei);
      entityNames.add(seen.get(key) as number);
      messages.push(`Two tables are named "${entity.name.trim()}".`);
    } else seen.set(key, ei);
    if (entity.attributes.length > 60) messages.push(`${entity.name || `Table ${ei + 1}`} has more than 60 columns.`);
    if (entity.attributes.length === 0) messages.push(`${entity.name || `Table ${ei + 1}`} has no columns.`);
    const columns = new Map<string, number>();
    entity.attributes.forEach((attribute, ai) => {
      const column = attribute.name.trim().toLowerCase();
      if (!column) {
        attributeNames.add(`${ei}:${ai}`);
        messages.push(`${entity.name || `Table ${ei + 1}`} has a column without a name.`);
      } else if (columns.has(column)) {
        attributeNames.add(`${ei}:${ai}`);
        attributeNames.add(`${ei}:${columns.get(column)}`);
        messages.push(`${entity.name || `Table ${ei + 1}`} has two columns named "${attribute.name.trim()}".`);
      } else columns.set(column, ai);
    });
  });
  return { messages: Array.from(new Set(messages)), entityNames, attributeNames };
}

export function countLowConfidence(body: ProposalBody, threshold: number): number {
  let count = 0;
  for (const entity of body.entities) {
    if (entity.confidence < threshold) count += 1;
    for (const attribute of entity.attributes) if (attribute.confidence < threshold) count += 1;
  }
  for (const rel of body.relationships) if (rel.confidence < threshold) count += 1;
  return count;
}

/** Proposal -> diagram. Edges always run from the referenced ("one") table to the referencing one. */
export function proposalToDiagram(body: ProposalBody, threshold: number): { tables: DiagramTable[]; links: DiagramLink[] } {
  const idByName = new Map<string, string>();
  const tables: DiagramTable[] = body.entities.map((entity, index) => {
    const id = `e${index}`;
    if (!idByName.has(entity.name)) idByName.set(entity.name, id);
    return {
      id,
      title: entity.name,
      schema: "sandbox",
      note: `How sure: ${CONFIDENCE_LABEL[confidenceLevel(entity.confidence, threshold)]}`,
      low: entity.confidence < threshold,
      columns: entity.attributes.map((a) => ({ name: a.name, type: a.type_hint, pk: a.key === "primary", fk: a.key === "foreign", nullable: a.nullable, unique: a.key === "unique", low: a.confidence < threshold })),
    };
  });

  const links: DiagramLink[] = [];
  const covered = new Set<string>();
  body.relationships.forEach((rel, index) => {
    const swap = rel.cardinality === "many_to_one";
    const parentName = swap ? rel.to_entity : rel.from_entity;
    const childName = swap ? rel.from_entity : rel.to_entity;
    const from = idByName.get(parentName);
    const to = idByName.get(childName);
    if (!from || !to) return;
    covered.add(`${from}>${to}`);
    covered.add(`${to}>${from}`);
    links.push({
      id: `r${index}`,
      from,
      to,
      fromColumn: swap ? rel.to_attribute : rel.from_attribute,
      toColumn: swap ? rel.from_attribute : rel.to_attribute,
      label: rel.cardinality === "one_to_one" ? "1 : 1" : rel.cardinality === "many_to_many" ? "N : M" : "1 : N",
      low: rel.confidence < threshold,
      title: `${parentName} to ${childName}, ${rel.cardinality.replace(/_/g, " ")}`,
    });
  });
  // Foreign keys that no listed relationship covers are still drawn.
  body.entities.forEach((entity, ei) => {
    entity.attributes.forEach((attribute, ai) => {
      if (attribute.key !== "foreign" || !attribute.references) return;
      const from = idByName.get(attribute.references.entity);
      const to = `e${ei}`;
      if (!from || covered.has(`${from}>${to}`)) return;
      covered.add(`${from}>${to}`);
      links.push({ id: `f${ei}-${ai}`, from, to, fromColumn: attribute.references.attribute, toColumn: attribute.name, label: "1 : N", low: attribute.confidence < threshold, title: `${entity.name}.${attribute.name} references ${attribute.references.entity}.${attribute.references.attribute}` });
    });
  });
  return { tables, links };
}
