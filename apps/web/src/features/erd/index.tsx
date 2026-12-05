// Schema ERD (F-020): the live connected schema as an interactive diagram.
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Database, Download, LayoutGrid, Maximize2, RefreshCw, Search, Workflow } from "lucide-react";
import { Badge, Button, Checkbox, cn, Dropdown, EmptyState, ErrorState, Input, LoadingBlock, useToast } from "@/components";
import { downloadBlob, downloadText } from "@/lib/csv";
import { formatRelativeTime } from "@/lib/format";
import { useDocumentTitle, useRefreshSchema, useSchema } from "@/lib/hooks";
import { allTables, findTable } from "@/lib/schema";
import { useWorkspace } from "@/lib/workspace";
import { SchemaDiagram, type DiagramApi } from "./Diagram";
import { buildDiagramSvg, svgToPng } from "./exportImage";
import { snapshotToDiagram } from "./model";
import { TableDetails } from "./TableDetails";

const SCHEMAS_KEY = "qf.erd.schemas";

function readHiddenSchemas(): string[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(SCHEMAS_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

export default function ErdPage() {
  useDocumentTitle("Schema ERD");
  const { connection, connectionId, connectionsLoading, connectionsError } = useWorkspace();
  const schema = useSchema(connectionId);
  const refresh = useRefreshSchema();
  const toast = useToast();
  const snapshot = schema.data;

  const [hidden, setHidden] = useState<string[]>(readHiddenSchemas);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [exporting, setExporting] = useState(false);
  const diagramApi = useRef<DiagramApi | null>(null);
  const listId = useId();

  useEffect(() => {
    try {
      window.localStorage.setItem(SCHEMAS_KEY, JSON.stringify(hidden));
    } catch {
      // preference only
    }
  }, [hidden]);

  useEffect(() => setSelectedId(null), [connectionId]);

  const schemaNames = useMemo(() => snapshot?.schemas.map((ns) => ns.name) ?? [], [snapshot]);
  const visibleSchemas = useMemo(() => new Set(schemaNames.filter((name) => !hidden.includes(name))), [schemaNames, hidden]);
  const diagram = useMemo(() => snapshotToDiagram(snapshot, visibleSchemas), [snapshot, visibleSchemas]);
  const selectedTable = selectedId ? findTable(snapshot, selectedId) : undefined;

  // Drop the selection when its table is filtered out or disappears after a refresh.
  useEffect(() => {
    if (selectedId && !diagram.tables.some((t) => t.id === selectedId)) setSelectedId(null);
  }, [diagram, selectedId]);

  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    return allTables(snapshot)
      .filter((t) => visibleSchemas.has(t.schema))
      .map((t) => {
        const column = t.columns.find((c) => c.name.toLowerCase().includes(needle));
        const nameHit = t.qualified_name.toLowerCase().includes(needle);
        return nameHit || column ? { table: t, column: nameHit ? null : (column?.name ?? null), rank: nameHit ? 0 : 1 } : null;
      })
      .filter((m): m is NonNullable<typeof m> => m !== null)
      .sort((a, b) => a.rank - b.rank || a.table.qualified_name.localeCompare(b.table.qualified_name))
      .slice(0, 8);
  }, [query, snapshot, visibleSchemas]);

  useEffect(() => setActiveIndex(0), [query]);

  function focusTable(id: string) {
    const table = findTable(snapshot, id);
    if (!table) return;
    if (!visibleSchemas.has(table.schema)) {
      setHidden((current) => current.filter((name) => name !== table.schema));
      // The node appears on the next render; focus once it has been laid out.
      window.setTimeout(() => diagramApi.current?.focus(id), 250);
    } else {
      diagramApi.current?.focus(id);
    }
    setSelectedId(id);
    setSearchOpen(false);
  }

  async function exportDiagram(kind: "svg" | "png") {
    const positions = diagramApi.current?.positions() ?? {};
    const name = `${connection?.database_name ?? "schema"}-erd`;
    setExporting(true);
    try {
      const { svg, width, height } = buildDiagramSvg(diagram.tables, diagram.links, positions);
      if (kind === "svg") downloadText(`${name}.svg`, svg, "image/svg+xml");
      else downloadBlob(`${name}.png`, await svgToPng(svg, width, height));
      toast.success(`Exported ${diagram.tables.length} tables as ${kind.toUpperCase()}.`);
    } catch (error) {
      toast.error(error);
    } finally {
      setExporting(false);
    }
  }

  function refreshSchema() {
    if (!connectionId) return;
    refresh.mutate(connectionId, {
      onSuccess: (result) => toast.success(result.changed ? `Schema changed. Now at version ${result.snapshot.version}.` : "Schema is up to date."),
      onError: (error) => toast.error(error),
    });
  }

  if (!connectionId) {
    return (
      <div className="flex h-full items-center justify-center">
        {connectionsLoading ? (
          <LoadingBlock label="Loading connections…" />
        ) : connectionsError ? (
          <ErrorState error={connectionsError} title="Could not load connections" />
        ) : (
          <EmptyState
            icon={<Database />}
            title="No connection selected"
            description="The ERD is drawn from the schema of the active connection."
            action={
              <Link to="/connections" className="qf-link text-sm">
                Open Connections
              </Link>
            }
          />
        )}
      </div>
    );
  }

  const totalTables = allTables(snapshot).length;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-surface px-4 py-2.5">
        <div className="mr-auto min-w-0">
          <h1 className="flex items-center gap-2 text-base">
            <Workflow className="h-4 w-4 text-accent" aria-hidden="true" />
            Schema ERD
          </h1>
          <p className="mt-0.5 truncate text-xs text-muted">
            {connection?.display_name ?? "Connection"}
            {snapshot && (
              <>
                {" "}
                · schema v{snapshot.version} · captured {formatRelativeTime(snapshot.captured_at)} · {diagram.tables.length} of {totalTables} tables · {diagram.links.length} relationships
              </>
            )}
          </p>
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" aria-hidden="true" />
          <Input
            type="search"
            role="combobox"
            aria-label="Find a table or column"
            aria-expanded={searchOpen && matches.length > 0}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={searchOpen && matches[activeIndex] ? `${listId}-${activeIndex}` : undefined}
            placeholder="Find table or column…"
            className="pl-8"
            value={query}
            disabled={!snapshot}
            onChange={(e) => {
              setQuery(e.target.value);
              setSearchOpen(true);
            }}
            onFocus={() => setSearchOpen(true)}
            onBlur={() => window.setTimeout(() => setSearchOpen(false), 120)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setSearchOpen(true);
                setActiveIndex((i) => Math.min(matches.length - 1, i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIndex((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter") {
                const hit = matches[activeIndex];
                if (hit) {
                  e.preventDefault();
                  focusTable(hit.table.qualified_name);
                }
              } else if (e.key === "Escape") {
                setSearchOpen(false);
              }
            }}
          />
          {searchOpen && query.trim() !== "" && (
            <ul id={listId} role="listbox" aria-label="Matching tables" className="absolute left-0 right-0 top-full z-30 mt-1 max-h-72 overflow-y-auto rounded-md border border-line bg-raised py-1 shadow-pop">
              {matches.length === 0 ? (
                <li className="px-3 py-2 text-xs text-muted">No table or column matches "{query.trim()}".</li>
              ) : (
                matches.map((match, index) => (
                  <li
                    key={match.table.qualified_name}
                    id={`${listId}-${index}`}
                    role="option"
                    aria-selected={index === activeIndex}
                    className={cn("cursor-pointer px-3 py-1.5 text-xs", index === activeIndex ? "bg-accent-soft text-fg" : "text-fg hover:bg-sunken")}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      focusTable(match.table.qualified_name);
                    }}
                    onMouseEnter={() => setActiveIndex(index)}
                  >
                    <span className="font-mono font-medium">{match.table.qualified_name}</span>
                    {match.column && <span className="ml-2 font-mono text-muted">column {match.column}</span>}
                  </li>
                ))
              )}
            </ul>
          )}
        </div>

        <fieldset className="flex items-center gap-3" disabled={!snapshot}>
          <legend className="sr-only">Schemas shown</legend>
          {schemaNames.map((name) => {
            const count = snapshot?.schemas.find((ns) => ns.name === name)?.tables.length ?? 0;
            return (
              <Checkbox
                key={name}
                checked={!hidden.includes(name)}
                onChange={(e) => setHidden((current) => (e.target.checked ? current.filter((n) => n !== name) : [...current, name]))}
                label={
                  <span className="text-xs">
                    {name} <span className="text-subtle">({count})</span>
                  </span>
                }
              />
            );
          })}
        </fieldset>

        <div className="flex items-center gap-1.5">
          <Button size="sm" icon={<LayoutGrid />} onClick={() => diagramApi.current?.relayout()} disabled={diagram.tables.length === 0} title="Discard manual positions and lay the tables out again">
            Auto layout
          </Button>
          <Button size="sm" icon={<Maximize2 />} onClick={() => diagramApi.current?.fit()} disabled={diagram.tables.length === 0}>
            Fit
          </Button>
          <Dropdown
            align="right"
            disabled={diagram.tables.length === 0 || exporting}
            triggerClassName="inline-flex h-7 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-2.5 text-xs font-medium shadow-sm hover:bg-sunken disabled:opacity-55"
            trigger={
              <>
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                {exporting ? "Exporting…" : "Export"}
              </>
            }
            items={[
              { id: "png", label: "PNG image", description: "Current layout, 2x resolution", onSelect: () => void exportDiagram("png") },
              { id: "svg", label: "SVG vector", description: "Scales without blur; editable", onSelect: () => void exportDiagram("svg") },
            ]}
          />
          <Button size="sm" icon={<RefreshCw className={cn(refresh.isPending && "animate-spin")} />} onClick={refreshSchema} disabled={refresh.isPending} title="Re-introspect the database">
            Refresh schema
          </Button>
        </div>
      </header>

      <div className="relative flex min-h-0 flex-1">
        <div className="relative min-h-0 min-w-0 flex-1 bg-canvas">
          {schema.isLoading ? (
            <LoadingBlock label="Loading schema…" className="h-full" />
          ) : schema.error ? (
            <ErrorState error={schema.error} title="Could not load the schema" onRetry={() => void schema.refetch()} className="h-full" />
          ) : diagram.tables.length === 0 ? (
            <div className="flex h-full items-center justify-center">
              <EmptyState
                icon={<Workflow />}
                title={totalTables === 0 ? "This database has no tables yet" : "No tables in the selected schemas"}
                description={
                  totalTables === 0
                    ? "Create tables from an image or a CSV import, then refresh the schema."
                    : "Tick a schema in the toolbar to show its tables. Approved image proposals and imports live in sandbox."
                }
                action={
                  totalTables === 0 ? undefined : (
                    <Button size="sm" onClick={() => setHidden([])}>
                      Show all schemas
                    </Button>
                  )
                }
              />
            </div>
          ) : (
            <SchemaDiagram
              tables={diagram.tables}
              links={diagram.links}
              selectedId={selectedId}
              onSelect={setSelectedId}
              apiRef={diagramApi}
              ariaLabel={`Entity relationship diagram of ${connection?.display_name ?? "the connected database"}`}
            >
              <div className="pointer-events-none absolute left-3 top-3 flex flex-wrap gap-1.5">
                <Badge className="bg-surface">Drag tables to rearrange · scroll to zoom · click a table for details</Badge>
              </div>
            </SchemaDiagram>
          )}
        </div>

        {selectedTable && snapshot && (
          <div className="absolute inset-x-0 bottom-0 z-20 h-[55%] border-t border-line shadow-pop lg:static lg:h-auto lg:w-[22rem] lg:shrink-0 lg:border-l lg:border-t-0 lg:shadow-none">
            <TableDetails table={selectedTable} snapshot={snapshot} onClose={() => setSelectedId(null)} onFocusTable={focusTable} />
          </div>
        )}
      </div>
    </div>
  );
}
