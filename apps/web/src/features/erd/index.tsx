// Schema diagram (F-020): the live connected schema as an interactive diagram.
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Cable, Check, ChevronDown, Download, KeyRound, LayoutGrid, Link2, Maximize2, RefreshCw, Search, Workflow } from "lucide-react";
import { Button, cn, Dropdown, EmptyState, ErrorState, Input, Skeleton, useToast } from "@/components";
import { downloadBlob, downloadText } from "@/lib/csv";
import { formatRelativeTime, pluralize, tableGroupName } from "@/lib/format";
import { useDocumentTitle, useRefreshSchema, useSchema } from "@/lib/hooks";
import { allTables, findTable } from "@/lib/schema";
import { useWorkspace } from "@/lib/workspace";
import { SchemaDiagram, type DiagramApi } from "./Diagram";
import { buildDiagramSvg, svgToPng } from "./exportImage";
import { snapshotToDiagram } from "./model";
import { TableDetails } from "./TableDetails";

const SCHEMAS_KEY = "qf.erd.schemas";
const TOOL_PILL = "h-9 gap-1.5 border border-line-strong bg-surface px-3.5 text-xs font-medium text-fg shadow-soft hover:bg-sunken";

function readHiddenSchemas(): string[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(SCHEMAS_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

function Legend() {
  return (
    <div className="pointer-events-none absolute left-3 top-3 z-10 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-full bg-surface/95 px-3.5 py-1.5 text-2xs text-muted shadow-soft ring-1 ring-line">
      <span className="font-semibold text-fg">Key</span>
      <span className="inline-flex items-center gap-1">
        <KeyRound className="h-3 w-3 text-brand" aria-hidden="true" />
        Primary key
      </span>
      <span className="inline-flex items-center gap-1">
        <Link2 className="h-3 w-3 text-muted" aria-hidden="true" />
        Links to another table
      </span>
      <span className="inline-flex items-center gap-1">
        <span className="rounded-full px-1.5 font-semibold ring-1 ring-line-strong">1 : N</span>
        one row to many
      </span>
      <span className="inline-flex items-center gap-1">
        <span className="font-mono font-semibold">*</span>
        required
      </span>
    </div>
  );
}

export default function ErdPage() {
  useDocumentTitle("Schema diagram");
  const navigate = useNavigate();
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
    const name = `${connection?.database_name ?? "schema"}-diagram`;
    setExporting(true);
    try {
      const { svg, width, height } = buildDiagramSvg(diagram.tables, diagram.links, positions);
      if (kind === "svg") downloadText(`${name}.svg`, svg, "image/svg+xml");
      else downloadBlob(`${name}.png`, await svgToPng(svg, width, height));
      toast.success(`Saved a picture of ${pluralize(diagram.tables.length, "table")} as ${kind.toUpperCase()}.`);
    } catch (error) {
      toast.error(error);
    } finally {
      setExporting(false);
    }
  }

  function refreshSchema() {
    if (!connectionId) return;
    refresh.mutate(connectionId, {
      onSuccess: (result) => toast.success(result.changed ? "Tables refreshed. The diagram now shows the latest structure." : "Already up to date."),
      onError: (error) => toast.error(error),
    });
  }

  if (!connectionId) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        {connectionsLoading ? (
          <Skeleton className="h-64 w-full max-w-lg rounded-2xl" />
        ) : connectionsError ? (
          <ErrorState error={connectionsError} title="We couldn't load your databases" />
        ) : (
          <div className="qf-card w-full max-w-lg">
            <EmptyState
              icon={<Cable />}
              title="Connect a database first"
              description="The diagram is drawn from the tables of the database you're connected to."
              action={
                <Button variant="primary" onClick={() => navigate("/connections")}>
                  Go to Databases
                </Button>
              }
            />
          </div>
        )}
      </div>
    );
  }

  const totalTables = allTables(snapshot).length;
  const empty = diagram.tables.length === 0;

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 p-3 sm:px-5 sm:py-4">
      {/* Page header */}
      <header className="flex shrink-0 flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold leading-tight tracking-tight">Schema diagram</h1>
          <p className="mt-0.5 text-sm text-muted">See how your tables connect. Click a table to see its columns and links.</p>
          {snapshot && (
            <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-muted">
              <span className="rounded-full bg-surface px-2.5 py-0.5 font-medium text-fg ring-1 ring-line">{connection?.display_name ?? "Database"}</span>
              <span className="rounded-full bg-surface px-2.5 py-0.5 ring-1 ring-line">
                {diagram.tables.length} of {pluralize(totalTables, "table")}
              </span>
              <span className="rounded-full bg-surface px-2.5 py-0.5 ring-1 ring-line">{pluralize(diagram.links.length, "link")}</span>
              <span className="rounded-full bg-surface px-2.5 py-0.5 ring-1 ring-line">checked {formatRelativeTime(snapshot.captured_at)}</span>
            </p>
          )}
        </div>
        <Button variant="outline" icon={<RefreshCw className={cn(refresh.isPending && "animate-spin")} />} onClick={refreshSchema} disabled={refresh.isPending} title="Look at the database again for new or changed tables">
          Refresh tables
        </Button>
      </header>

      <section className="qf-card flex min-h-0 flex-1 flex-col overflow-hidden" aria-label="Diagram">
        {/* Toolbar */}
        <div role="toolbar" aria-label="Diagram tools" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-3">
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden="true" />
            <Input
              type="search"
              role="combobox"
              aria-label="Find a table or column"
              aria-expanded={searchOpen && matches.length > 0}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={searchOpen && matches[activeIndex] ? `${listId}-${activeIndex}` : undefined}
              placeholder="Find a table or column…"
              className="h-9 rounded-full pl-10"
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
              <ul id={listId} role="listbox" aria-label="Matching tables" className="absolute left-0 right-0 top-full z-30 mt-2 max-h-72 overflow-y-auto rounded-2xl border border-line/80 bg-raised p-1.5 shadow-pop">
                {matches.length === 0 ? (
                  <li className="px-3 py-2 text-xs text-muted">No table or column matches "{query.trim()}".</li>
                ) : (
                  matches.map((match, index) => (
                    <li
                      key={match.table.qualified_name}
                      id={`${listId}-${index}`}
                      role="option"
                      aria-selected={index === activeIndex}
                      className={cn("cursor-pointer rounded-xl px-3 py-2 text-xs", index === activeIndex ? "bg-accent-soft text-fg" : "text-fg hover:bg-sunken")}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        focusTable(match.table.qualified_name);
                      }}
                      onMouseEnter={() => setActiveIndex(index)}
                    >
                      <span className="font-mono font-semibold">{match.table.qualified_name}</span>
                      {match.column && <span className="ml-2 font-mono text-muted">column {match.column}</span>}
                    </li>
                  ))
                )}
              </ul>
            )}
          </div>

          {schemaNames.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Table groups to show">
              {schemaNames.map((name) => {
                const count = snapshot?.schemas.find((ns) => ns.name === name)?.tables.length ?? 0;
                const shown = !hidden.includes(name);
                return (
                  <button
                    key={name}
                    type="button"
                    aria-pressed={shown}
                    title={shown ? `Hide ${tableGroupName(name)}` : `Show ${tableGroupName(name)}`}
                    onClick={() => setHidden((current) => (shown ? [...current, name] : current.filter((n) => n !== name)))}
                    className={cn(
                      "inline-flex h-9 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors",
                      shown ? "border-accent/30 bg-accent-soft text-accent" : "border-line-strong bg-surface text-muted hover:bg-sunken",
                    )}
                  >
                    {shown ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <span className="h-3.5 w-3.5 rounded-full ring-1 ring-line-strong" aria-hidden="true" />}
                    {tableGroupName(name)}
                    <span className="opacity-75">{count}</span>
                  </button>
                );
              })}
            </div>
          )}

          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Button size="sm" className="h-9" icon={<LayoutGrid />} onClick={() => diagramApi.current?.relayout()} disabled={empty} title="Put every table back in a tidy layout">
              Auto layout
            </Button>
            <Button size="sm" className="h-9" icon={<Maximize2 />} onClick={() => diagramApi.current?.fit()} disabled={empty} title="Zoom so every table fits">
              Fit
            </Button>
            <Dropdown
              align="right"
              label="Export the diagram"
              disabled={empty || exporting}
              triggerClassName={TOOL_PILL}
              trigger={
                <>
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  {exporting ? "Exporting…" : "Export"}
                  <ChevronDown className="h-3 w-3 text-muted" aria-hidden="true" />
                </>
              }
              items={[
                { id: "png", label: "PNG picture", description: "The current layout, sharp at 2x size", onSelect: () => void exportDiagram("png") },
                { id: "svg", label: "SVG drawing", description: "Stays sharp at any size; editable", onSelect: () => void exportDiagram("svg") },
              ]}
            />
          </div>
        </div>

        {/* Canvas and details */}
        <div className="relative flex min-h-0 flex-1">
          <div className="relative min-h-0 min-w-0 flex-1 bg-canvas/60">
            {schema.isLoading ? (
              <div className="grid h-full grid-cols-2 gap-6 p-8 md:grid-cols-3" aria-busy="true">
                <span className="sr-only">Loading your tables…</span>
                {Array.from({ length: 6 }, (_, i) => (
                  <Skeleton key={i} className="h-40 rounded-2xl" />
                ))}
              </div>
            ) : schema.error ? (
              <ErrorState error={schema.error} title="We couldn't load your tables" onRetry={() => void schema.refetch()} className="h-full" />
            ) : empty ? (
              <div className="flex h-full items-center justify-center">
                <EmptyState
                  icon={<Workflow />}
                  title={totalTables === 0 ? "This database has no tables yet" : "No tables in the groups you picked"}
                  description={
                    totalTables === 0
                      ? "Create tables with Diagram to tables or Import, then press Refresh tables."
                      : "Turn on a group in the toolbar to show its tables. Tables made from diagrams and imports are in the Imported tables group."
                  }
                  action={
                    totalTables === 0 ? (
                      <Button variant="primary" onClick={() => navigate("/image-to-sql")}>
                        Go to Diagram to tables
                      </Button>
                    ) : (
                      <Button variant="primary" onClick={() => setHidden([])}>
                        Show all groups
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
                ariaLabel={`Diagram of the tables in ${connection?.display_name ?? "the connected database"}`}
              >
                <Legend />
              </SchemaDiagram>
            )}
          </div>

          {selectedTable && snapshot && (
            <div className="absolute inset-x-0 bottom-0 z-20 h-[55%] overflow-hidden rounded-t-2xl border-t border-line shadow-pop lg:static lg:h-auto lg:w-[22rem] lg:shrink-0 lg:rounded-none lg:border-l lg:border-t-0 lg:shadow-none">
              <TableDetails table={selectedTable} snapshot={snapshot} onClose={() => setSelectedId(null)} onFocusTable={focusTable} />
            </div>
          )}
        </div>

        <p className="shrink-0 border-t border-line px-4 py-2 text-2xs text-muted">Drag tables to move them · scroll or pinch to zoom · click a table for its details</p>
      </section>
    </div>
  );
}
