// Editable form of a schema proposal: entity cards (name, columns, keys) and the relationship list.
// Every change produces a new ProposalBody; nothing here talks to the server.
import { memo } from "react";
import { ArrowRight, CheckCheck, Plus, Trash2 } from "lucide-react";
import { Badge, Button, Checkbox, cn, IconButton, Input, Select } from "@/components";
import type { Cardinality, ProposalAttribute, ProposalBody, ProposalEntity, ProposalRelationship } from "@/lib/api/types";
import { ConfidenceChip } from "./parts";
import {
  addAttribute,
  BASE_TYPES,
  buildType,
  CARDINALITIES,
  confirmEntity,
  newEntity,
  newRelationship,
  parseType,
  relationshipReference,
  removeAttribute,
  removeEntity,
  renameEntity,
  updateAttribute,
  type ProposalIssues,
} from "./proposalModel";

const SEP = "\u0000";
const COMPACT = "h-8 text-xs";

type KeyChoice = "" | "primary" | "foreign" | "unique";

interface ReferenceOption {
  value: string;
  label: string;
  entity: string;
  attribute: string;
  primary: boolean;
}

function referenceOptions(body: ProposalBody): ReferenceOption[] {
  const options: ReferenceOption[] = [];
  for (const entity of body.entities) {
    for (const attribute of entity.attributes) {
      if (!entity.name || !attribute.name) continue;
      options.push({ value: `${entity.name}${SEP}${attribute.name}`, label: `${entity.name}.${attribute.name}`, entity: entity.name, attribute: attribute.name, primary: attribute.key === "primary" });
    }
  }
  // Primary keys first: they are what a foreign key normally points at.
  return options.sort((a, b) => Number(b.primary) - Number(a.primary));
}

/** Best guess for a new foreign key: a primary key of another table with the same column name, else any other primary key. */
function guessReference(options: ReferenceOption[], entityName: string, attributeName: string): ProposalAttribute["references"] {
  const others = options.filter((option) => option.entity !== entityName && option.primary);
  const hit = others.find((option) => option.attribute === attributeName) ?? others[0];
  return hit ? { entity: hit.entity, attribute: hit.attribute } : null;
}

interface AttributeRowProps {
  entityName: string;
  attribute: ProposalAttribute;
  index: number;
  threshold: number;
  readOnly: boolean;
  invalidName: boolean;
  references: ReferenceOption[];
  /** Where a relationship points this column when it has no explicit reference of its own. */
  derivedReference: ProposalAttribute["references"];
  onChange(patch: Partial<ProposalAttribute>): void;
  onRemove(): void;
}

function AttributeRow({ entityName, attribute, index, threshold, readOnly, invalidName, references, derivedReference, onChange, onRemove }: AttributeRowProps) {
  const type = parseType(attribute.type_hint);
  const knownBase = (BASE_TYPES as readonly string[]).includes(type.base);
  const hasArgs = type.base === "varchar" || type.base === "numeric";
  const low = attribute.confidence < threshold;
  const label = `${entityName || "table"} column ${attribute.name || index + 1}`;
  // An explicit reference wins; without one the server takes the column from the relationship, so show that.
  const fromRelationship = !attribute.references && derivedReference !== null;
  const effectiveReference = attribute.references ?? derivedReference;
  const referenceValue = effectiveReference ? `${effectiveReference.entity}${SEP}${effectiveReference.attribute}` : "";
  const referenceKnown = referenceValue === "" || references.some((option) => option.value === referenceValue);
  const candidates = references.filter((option) => !(option.entity === entityName && option.attribute === attribute.name));

  return (
    <li className={cn("flex flex-wrap items-center gap-1.5 px-4 py-2.5", low && "bg-warning-soft/60")}>
      {/* Sized by the pane, not the viewport: the controls wrap when the editor column is narrow. */}
      <div className="contents">
        <Input
          aria-label={`${label}: name`}
          className={cn(COMPACT, "min-w-0 flex-[2_1_8rem] font-mono")}
          value={attribute.name}
          invalid={invalidName}
          disabled={readOnly}
          maxLength={63}
          spellCheck={false}
          onChange={(e) => onChange({ name: e.target.value })}
        />
        <Select
          aria-label={`${label}: type`}
          className={cn(COMPACT, "font-mono")}
          wrapperClassName="min-w-0 flex-[1_1_7.5rem]"
          value={type.base}
          disabled={readOnly}
          onChange={(e) => onChange({ type_hint: buildType(e.target.value, e.target.value === type.base ? type.args : "") })}
        >
          {!knownBase && <option value={type.base}>{type.base}</option>}
          {BASE_TYPES.map((base) => (
            <option key={base} value={base}>
              {base}
            </option>
          ))}
        </Select>
        <Input
          aria-label={`${label}: ${type.base === "numeric" ? "precision and scale" : "length"}`}
          className={cn(COMPACT, "w-16 flex-none px-2 font-mono")}
          placeholder={type.base === "varchar" ? "255" : type.base === "numeric" ? "10,2" : "-"}
          title={type.base === "varchar" ? "Maximum length" : type.base === "numeric" ? "Precision, scale (optional)" : "This type takes no length"}
          value={hasArgs ? type.args : ""}
          disabled={readOnly || !hasArgs}
          inputMode="numeric"
          maxLength={9}
          onChange={(e) => {
            const args = e.target.value.replace(/[^\d,]/g, "");
            // Keep partial input (for example an empty length) instead of snapping back to the default.
            onChange({ type_hint: args === "" ? (type.base === "numeric" ? "numeric" : "varchar()") : `${type.base}(${args})` });
          }}
          onBlur={() => hasArgs && attribute.type_hint !== buildType(type.base, type.args) && onChange({ type_hint: buildType(type.base, type.args) })}
        />
        <Select
          aria-label={`${label}: key`}
          className={COMPACT}
          wrapperClassName="min-w-0 flex-[1_1_7.5rem]"
          value={attribute.key ?? ""}
          disabled={readOnly}
          onChange={(e) => {
            const key = (e.target.value as KeyChoice) || null;
            onChange(key === "foreign" ? { key, references: attribute.references ?? guessReference(references, entityName, attribute.name) } : { key });
          }}
        >
          <option value="">No key</option>
          <option value="primary">Primary key</option>
          <option value="foreign">Foreign key</option>
          <option value="unique">Unique</option>
        </Select>
        {attribute.key === "foreign" && (
          <div className="order-last flex min-w-0 basis-full flex-wrap items-center gap-1.5">
            <ArrowRight className="h-3.5 w-3.5 shrink-0 text-info" aria-hidden="true" />
            <span className="shrink-0 text-2xs text-muted">references</span>
            <Select
              aria-label={`${label}: referenced column`}
              className={cn(COMPACT, "font-mono")}
              wrapperClassName="min-w-[12rem] flex-1 sm:max-w-xs"
              value={referenceValue}
              invalid={referenceValue === "" || !referenceKnown}
              disabled={readOnly}
              onChange={(e) => {
                const [entity, column] = e.target.value.split(SEP);
                onChange({ key: "foreign", references: entity && column ? { entity, attribute: column } : null });
              }}
            >
              <option value="">Choose a column…</option>
              {!referenceKnown && effectiveReference && (
                <option value={referenceValue}>
                  {effectiveReference.entity}.{effectiveReference.attribute} (missing)
                </option>
              )}
              {candidates.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                  {option.primary ? " (PK)" : ""}
                </option>
              ))}
            </Select>
            {fromRelationship && referenceKnown && <span className="basis-full text-2xs text-muted">Taken from the relationship between the two tables.</span>}
            {(referenceValue === "" || !referenceKnown) && (
              <span className="basis-full text-2xs text-warning">No foreign key will be created until this points at an existing column.</span>
            )}
          </div>
        )}
      </div>
      <div className="ml-auto flex h-8 items-center gap-2">
        <Checkbox
          aria-label={`${label}: can be empty`}
          checked={attribute.nullable}
          disabled={readOnly || attribute.key === "primary"}
          onChange={(e) => onChange({ nullable: e.target.checked })}
          label={<span className="text-2xs text-muted">Optional</span>}
        />
        <ConfidenceChip compact value={attribute.confidence} threshold={threshold} subject={label} />
        {!readOnly && (
          <IconButton label={`Remove column ${attribute.name || index + 1} from ${entityName || "table"}`} size="sm" onClick={onRemove}>
            <Trash2 />
          </IconButton>
        )}
      </div>
    </li>
  );
}

interface EntityCardProps {
  entity: ProposalEntity;
  index: number;
  threshold: number;
  readOnly: boolean;
  invalidName: boolean;
  invalidAttributes: Set<string>;
  references: ReferenceOption[];
  body: ProposalBody;
  onChange(next: ProposalBody): void;
}

function EntityCard({ entity, index, threshold, readOnly, invalidName, invalidAttributes, references, body, onChange }: EntityCardProps) {
  const lowCount = (entity.confidence < threshold ? 1 : 0) + entity.attributes.filter((a) => a.confidence < threshold).length;
  const hasPrimary = entity.attributes.some((a) => a.key === "primary");
  return (
    <section
      aria-label={`Table ${entity.name || index + 1}`}
      className={cn("overflow-hidden rounded-2xl bg-surface shadow-card ring-1", entity.confidence < threshold ? "ring-warning/50" : "ring-line/70")}
    >
      <header className="flex flex-wrap items-center gap-2 border-b border-line/70 px-4 py-3">
        <span className="font-mono text-xs text-subtle">sandbox.</span>
        <Input
          aria-label={`Name of table ${index + 1}`}
          className={cn(COMPACT, "w-44 flex-1 font-mono font-semibold sm:flex-none")}
          value={entity.name}
          invalid={invalidName}
          disabled={readOnly}
          maxLength={63}
          spellCheck={false}
          onChange={(e) => onChange(renameEntity(body, index, e.target.value))}
        />
        <ConfidenceChip value={entity.confidence} threshold={threshold} subject={`Table ${entity.name || index + 1}`} />
        {!hasPrimary && entity.attributes.length > 0 && (
          <Badge tone="warning" dot title="The table is still created, but rows can't be edited one by one without a primary key">
            No primary key
          </Badge>
        )}
        <span className="ml-auto flex items-center gap-1.5">
          {!readOnly && lowCount > 0 && (
            <Button size="sm" icon={<CheckCheck />} onClick={() => onChange(confirmEntity(body, index))} title="I checked this table against the picture; clear its not-sure flags">
              Looks right ({lowCount})
            </Button>
          )}
          {!readOnly && (
            <IconButton label={`Remove table ${entity.name || index + 1}`} size="sm" onClick={() => onChange(removeEntity(body, index))}>
              <Trash2 />
            </IconButton>
          )}
        </span>
      </header>
      {entity.attributes.length === 0 ? (
        <p className="px-4 py-3 text-xs text-muted">This table has no columns yet. Add at least one.</p>
      ) : (
        <ul className="divide-y divide-line/70">
          {entity.attributes.map((attribute, attributeIndex) => (
            <AttributeRow
              key={attributeIndex}
              entityName={entity.name}
              attribute={attribute}
              index={attributeIndex}
              threshold={threshold}
              readOnly={readOnly}
              invalidName={invalidAttributes.has(`${index}:${attributeIndex}`)}
              references={references}
              derivedReference={attribute.key === "foreign" && !attribute.references ? relationshipReference(body, entity.name, attribute.name) : null}
              onChange={(patch) => onChange(updateAttribute(body, index, attributeIndex, patch))}
              onRemove={() => onChange(removeAttribute(body, index, attributeIndex))}
            />
          ))}
        </ul>
      )}
      {!readOnly && (
        <div className="border-t border-line/70 px-4 py-2">
          <Button size="sm" variant="ghost" icon={<Plus />} disabled={entity.attributes.length >= 60} onClick={() => onChange(addAttribute(body, index))}>
            Add column
          </Button>
        </div>
      )}
    </section>
  );
}

function RelationshipRow({
  relationship,
  index,
  body,
  threshold,
  readOnly,
  onChange,
  onRemove,
}: {
  relationship: ProposalRelationship;
  index: number;
  body: ProposalBody;
  threshold: number;
  readOnly: boolean;
  onChange(patch: Partial<ProposalRelationship>): void;
  onRemove(): void;
}) {
  const names = body.entities.map((entity) => entity.name).filter(Boolean);
  const columnsOf = (name: string) => body.entities.find((entity) => entity.name === name)?.attributes.map((a) => a.name).filter(Boolean) ?? [];
  const label = `Relationship ${index + 1}`;
  const low = relationship.confidence < threshold;

  function side(which: "from" | "to") {
    const entity = which === "from" ? relationship.from_entity : relationship.to_entity;
    const attribute = which === "from" ? relationship.from_attribute : relationship.to_attribute;
    const columns = columnsOf(entity);
    const entityKnown = names.includes(entity);
    return (
      <div className="grid min-w-0 flex-[1_1_13rem] grid-cols-2 gap-1.5">
        <Select
          aria-label={`${label}: ${which === "from" ? "first" : "second"} table`}
          className={cn(COMPACT, "font-mono")}
          value={entity}
          invalid={!entityKnown}
          disabled={readOnly}
          onChange={(e) => onChange(which === "from" ? { from_entity: e.target.value, from_attribute: null } : { to_entity: e.target.value, to_attribute: null })}
        >
          {!entityKnown && <option value={entity}>{entity || "(none)"} (missing)</option>}
          {names.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </Select>
        <Select
          aria-label={`${label}: ${which === "from" ? "first" : "second"} column`}
          className={cn(COMPACT, "font-mono")}
          value={attribute ?? ""}
          disabled={readOnly}
          onChange={(e) => onChange(which === "from" ? { from_attribute: e.target.value || null } : { to_attribute: e.target.value || null })}
        >
          <option value="">(no column)</option>
          {attribute && !columns.includes(attribute) && <option value={attribute}>{attribute} (missing)</option>}
          {columns.map((column) => (
            <option key={column} value={column}>
              {column}
            </option>
          ))}
        </Select>
      </div>
    );
  }

  return (
    <li className={cn("flex flex-wrap items-center gap-1.5 px-4 py-2.5", low && "bg-warning-soft/60")}>
      <div className="contents">
        {side("from")}
        <Select
          aria-label={`${label}: cardinality`}
          className={COMPACT}
          wrapperClassName="flex-[0_1_9.5rem]"
          value={relationship.cardinality}
          disabled={readOnly}
          onChange={(e) => onChange({ cardinality: e.target.value as Cardinality })}
        >
          {CARDINALITIES.map((cardinality) => (
            <option key={cardinality.value} value={cardinality.value}>
              {cardinality.short} {cardinality.label}
            </option>
          ))}
        </Select>
        {side("to")}
      </div>
      <div className="ml-auto flex items-center gap-2">
        <ConfidenceChip compact value={relationship.confidence} threshold={threshold} subject={label} />
        {!readOnly && (
          <IconButton label={`Remove relationship ${index + 1}`} size="sm" onClick={onRemove}>
            <Trash2 />
          </IconButton>
        )}
      </div>
    </li>
  );
}

export interface ProposalEditorProps {
  body: ProposalBody;
  threshold: number;
  readOnly: boolean;
  issues: ProposalIssues;
  onChange(next: ProposalBody): void;
}

export const ProposalEditor = memo(function ProposalEditor({ body, threshold, readOnly, issues, onChange }: ProposalEditorProps) {
  const references = referenceOptions(body);

  function changeRelationship(index: number, patch: Partial<ProposalRelationship>) {
    onChange({ ...body, relationships: body.relationships.map((rel, i) => (i === index ? { ...rel, ...patch, confidence: 1 } : rel)) });
  }

  return (
    <div className="space-y-5">
      <section aria-labelledby="qf-proposal-tables">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h2 id="qf-proposal-tables" className="mr-auto text-base font-semibold">
            Tables <span className="font-normal text-muted">({body.entities.length})</span>
          </h2>
          {!readOnly && (
            <Button size="sm" icon={<Plus />} disabled={body.entities.length >= 30} onClick={() => onChange({ ...body, entities: [...body.entities, newEntity(body.entities)] })}>
              Add table
            </Button>
          )}
        </div>
        {body.entities.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-line-strong bg-surface/60 px-4 py-6 text-center text-sm text-muted">
            We didn't find any tables in this picture.{!readOnly && " Add one by hand, or try a clearer picture."}
          </p>
        ) : (
          <div className="space-y-3">
            <p className="hidden text-xs text-muted sm:block">Each row is one column: name, type, length, key, whether it can be empty, and how sure we are. Rows in amber are ones we're not sure about, so check them against the picture.</p>
            {body.entities.map((entity, index) => (
              <EntityCard
                key={index}
                entity={entity}
                index={index}
                threshold={threshold}
                readOnly={readOnly}
                invalidName={issues.entityNames.has(index)}
                invalidAttributes={issues.attributeNames}
                references={references}
                body={body}
                onChange={onChange}
              />
            ))}
          </div>
        )}
      </section>

      <section aria-labelledby="qf-proposal-relationships">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h2 id="qf-proposal-relationships" className="mr-auto text-base font-semibold">
            Links between tables <span className="font-normal text-muted">({body.relationships.length})</span>
          </h2>
          {!readOnly && (
            <Button
              size="sm"
              icon={<Plus />}
              disabled={body.entities.length === 0}
              onClick={() => {
                const relationship = newRelationship(body);
                if (relationship) onChange({ ...body, relationships: [...body.relationships, relationship] });
              }}
            >
              Add link
            </Button>
          )}
        </div>
        {body.relationships.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-line-strong bg-surface/60 px-4 py-4 text-center text-sm text-muted">No links between tables. Foreign keys set on columns above are still created.</p>
        ) : (
          <div className="overflow-hidden rounded-2xl bg-surface shadow-card ring-1 ring-line/70">
            <p className="border-b border-line/70 px-4 py-2.5 text-xs text-muted">
              For "1 : N" the first table is the "one" side. A link becomes a foreign key only when both columns are chosen.
            </p>
            <ul className="divide-y divide-line/70">
              {body.relationships.map((relationship, index) => (
                <RelationshipRow
                  key={index}
                  relationship={relationship}
                  index={index}
                  body={body}
                  threshold={threshold}
                  readOnly={readOnly}
                  onChange={(patch) => changeRelationship(index, patch)}
                  onRemove={() => onChange({ ...body, relationships: body.relationships.filter((_, i) => i !== index) })}
                />
              ))}
            </ul>
          </div>
        )}
      </section>
    </div>
  );
});
