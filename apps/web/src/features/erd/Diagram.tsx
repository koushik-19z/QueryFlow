// React Flow canvas for tables and relationships. Used by the live schema ERD and by Image to SQL.
import { memo, useEffect, useMemo, useRef, type MutableRefObject, type ReactNode } from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { KeyRound, Link2 } from "lucide-react";
import { cn } from "@/components";
import { useTheme } from "@/lib/theme";
import { diagramSignature, HEADER_HEIGHT, layoutDiagram, NODE_WIDTH, ROW_HEIGHT, type DiagramLink, type DiagramTable, type Point } from "./model";

type TableNodeData = {
  table: DiagramTable;
  dimmed: boolean;
  onSelect?: (id: string) => void;
};
type TableFlowNode = Node<TableNodeData, "table">;

const HIDDEN_HANDLE = "!h-1 !w-1 !min-h-0 !min-w-0 !border-0 !bg-transparent !opacity-0 !pointer-events-none";

const TableNodeView = memo(function TableNodeView({ id, data, selected }: NodeProps<TableFlowNode>) {
  const { table, dimmed, onSelect } = data;
  return (
    <div
      style={{ width: NODE_WIDTH }}
      className={cn(
        "overflow-hidden rounded-2xl bg-surface text-fg shadow-card transition-[opacity,box-shadow]",
        selected ? "shadow-pop ring-2 ring-brand" : table.low ? "ring-1 ring-warning/60" : "ring-1 ring-line hover:shadow-pop",
        dimmed && "opacity-35",
      )}
    >
      <div className="relative flex items-center gap-2 border-b border-line px-3" style={{ height: HEADER_HEIGHT }}>
        <Handle type="target" position={Position.Left} id="t:" isConnectable={false} className={HIDDEN_HANDLE} />
        <Handle type="source" position={Position.Right} id="s:" isConnectable={false} className={HIDDEN_HANDLE} />
        <span className={cn("h-2 w-2 shrink-0 rounded-full", selected ? "bg-brand" : "bg-chart-2")} aria-hidden="true" />
        {onSelect ? (
          <button
            type="button"
            onClick={() => onSelect(id)}
            className="nodrag min-w-0 flex-1 truncate rounded-md text-left text-[13px] font-semibold hover:text-accent"
            title={table.schema ? `${table.schema}.${table.title}` : table.title}
            aria-label={`Table ${table.schema ? `${table.schema}.` : ""}${table.title}, ${table.columns.length} columns. Show details.`}
            aria-pressed={selected}
          >
            {table.schema && <span className="font-normal text-muted">{table.schema}.</span>}
            {table.title || <span className="italic text-muted">unnamed</span>}
          </button>
        ) : (
          <span className="min-w-0 flex-1 truncate text-[13px] font-semibold" title={table.title}>
            {table.schema && <span className="font-normal text-muted">{table.schema}.</span>}
            {table.title || <span className="italic text-muted">unnamed</span>}
          </span>
        )}
        {table.note && (
          <span className={cn("shrink-0 rounded-full px-2 py-px text-2xs", table.low ? "bg-warning-soft font-medium text-warning" : "bg-sunken text-muted")}>{table.note}</span>
        )}
      </div>
      <ul className="pb-1.5">
        {table.columns.length === 0 && <li className="px-3 py-1.5 text-2xs italic text-muted">No columns</li>}
        {table.columns.map((column, index) => (
          <li
            key={`${column.name}-${index}`}
            style={{ height: ROW_HEIGHT }}
            className={cn("relative flex items-center gap-1.5 px-3 text-2xs", column.low && "bg-warning-soft/70", column.pk && !column.low && "bg-accent-soft/50")}
          >
            <Handle type="target" position={Position.Left} id={`t:${column.name}`} isConnectable={false} className={HIDDEN_HANDLE} />
            <Handle type="source" position={Position.Right} id={`s:${column.name}`} isConnectable={false} className={HIDDEN_HANDLE} />
            <span className="inline-flex w-3.5 shrink-0 justify-center">
              {column.pk ? (
                <KeyRound className="h-3 w-3 text-brand" role="img" aria-label="Primary key" />
              ) : column.fk ? (
                <Link2 className="h-3 w-3 text-muted" role="img" aria-label="Links to another table" />
              ) : null}
            </span>
            <span className={cn("min-w-0 flex-1 truncate font-mono", column.pk ? "font-semibold text-fg" : "text-fg")} title={column.name}>
              {column.name || <span className="italic text-muted">unnamed</span>}
            </span>
            <span className="max-w-[45%] shrink-0 truncate font-mono text-muted" title={`${column.type}${column.nullable ? "" : " NOT NULL"}${column.unique && !column.pk ? " UNIQUE" : ""}`}>
              {column.type}
              {!column.nullable && !column.pk && <span aria-hidden="true"> *</span>}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
});

const NODE_TYPES = { table: TableNodeView };

/** Whole-diagram fit. The top leaves room for the search/toolbar row and the key that
 *  float over the canvas, so no table header starts hidden under them. */
const FIT_PADDING = { top: "112px", bottom: "40px", x: "6%" } as const;

/** Resolves a design token (space separated RGB channels) to a concrete colour for SVG attributes. */
export function tokenColor(name: string): string {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return raw ? `rgb(${raw.split(/\s+/).join(", ")})` : "rgb(128, 128, 128)";
}

export interface DiagramApi {
  /** Discards manual positions and lays every table out again. */
  relayout(): void;
  fit(): void;
  focus(id: string): void;
  positions(): Record<string, Point>;
}

export interface SchemaDiagramProps {
  tables: DiagramTable[];
  links: DiagramLink[];
  selectedId?: string | null;
  onSelect?(id: string | null): void;
  apiRef?: MutableRefObject<DiagramApi | null>;
  showMiniMap?: boolean;
  ariaLabel?: string;
  className?: string;
  /** Overlay content (rendered above the canvas, for example an empty hint). */
  children?: ReactNode;
}

function DiagramInner({ tables, links, selectedId = null, onSelect, apiRef, showMiniMap = true, ariaLabel, className, children }: SchemaDiagramProps) {
  const flow = useReactFlow<TableFlowNode, Edge>();
  const { theme } = useTheme();
  const [nodes, setNodes, onNodesChange] = useNodesState<TableFlowNode>([]);
  const lastSignature = useRef<string | null>(null);
  const dragged = useRef(new Set<string>());
  const fitTimer = useRef<number | null>(null);
  const signature = diagramSignature(tables, links);

  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const selectNode = useMemo(() => (onSelect ? (id: string) => onSelectRef.current?.(id) : undefined), [!!onSelect]); // eslint-disable-line react-hooks/exhaustive-deps

  const neighbours = useMemo(() => {
    if (!selectedId) return null;
    const set = new Set<string>([selectedId]);
    for (const link of links) {
      if (link.from === selectedId) set.add(link.to);
      if (link.to === selectedId) set.add(link.from);
    }
    return set;
  }, [links, selectedId]);

  function scheduleFit() {
    if (fitTimer.current !== null) window.clearTimeout(fitTimer.current);
    fitTimer.current = window.setTimeout(() => {
      fitTimer.current = null;
      void flow.fitView({ padding: FIT_PADDING, maxZoom: 1.1, duration: 250 });
    }, 80);
  }
  useEffect(
    () => () => {
      if (fitTimer.current !== null) window.clearTimeout(fitTimer.current);
    },
    [],
  );

  useEffect(() => {
    const changed = signature !== lastSignature.current;
    lastSignature.current = signature;
    setNodes((previous) => {
      const known = new Map(previous.map((n) => [n.id, n.position]));
      let layout: Record<string, Point> | null = null;
      const place = (id: string): Point => {
        const keep = known.get(id);
        if (keep && (!changed || dragged.current.has(id))) return keep;
        layout ??= layoutDiagram(tables, links);
        return layout[id] ?? keep ?? { x: 0, y: 0 };
      };
      return tables.map<TableFlowNode>((table) => ({
        id: table.id,
        type: "table",
        position: place(table.id),
        selected: table.id === selectedId,
        data: { table, dimmed: neighbours !== null && !neighbours.has(table.id), onSelect: selectNode },
      }));
    });
    if (changed) scheduleFit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tables, links, signature, selectedId, neighbours, selectNode]);

  const edges = useMemo<Edge[]>(() => {
    const byId = new Map(tables.map((t) => [t.id, t]));
    const base = tokenColor("--qf-subtle");
    const accent = tokenColor("--qf-brand");
    const warning = tokenColor("--qf-warning");
    const labelFill = tokenColor("--qf-muted");
    const labelBg = tokenColor("--qf-surface");
    const labelLine = tokenColor("--qf-line-strong");
    const result: Edge[] = [];
    for (const link of links) {
      const from = byId.get(link.from);
      const to = byId.get(link.to);
      if (!from || !to || link.from === link.to) continue;
      const active = selectedId !== null && (link.from === selectedId || link.to === selectedId);
      const color = active ? accent : link.low ? warning : base;
      result.push({
        id: link.id,
        source: link.from,
        target: link.to,
        sourceHandle: link.fromColumn && from.columns.some((c) => c.name === link.fromColumn) ? `s:${link.fromColumn}` : "s:",
        targetHandle: link.toColumn && to.columns.some((c) => c.name === link.toColumn) ? `t:${link.toColumn}` : "t:",
        type: "smoothstep",
        label: link.label,
        ariaLabel: link.title,
        selectable: false,
        focusable: false,
        zIndex: active ? 2 : 0,
        markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16, color },
        style: { stroke: color, strokeWidth: active ? 2 : 1.5, strokeDasharray: link.low ? "5 4" : undefined, opacity: selectedId !== null && !active ? 0.3 : 1 },
        labelStyle: { fill: active ? accent : labelFill, fontSize: 10, fontWeight: 600 },
        labelBgStyle: { fill: labelBg, fillOpacity: 1, stroke: active ? accent : labelLine, strokeWidth: 1 },
        labelBgPadding: [7, 3],
        labelBgBorderRadius: 999,
      });
    }
    return result;
    // theme is a dependency because the resolved token colours change with it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tables, links, selectedId, theme]);

  useEffect(() => {
    if (!apiRef) return;
    apiRef.current = {
      relayout() {
        dragged.current.clear();
        const layout = layoutDiagram(tables, links);
        setNodes((previous) => previous.map((n) => ({ ...n, position: layout[n.id] ?? n.position })));
        scheduleFit();
      },
      fit() {
        void flow.fitView({ padding: FIT_PADDING, maxZoom: 1.1, duration: 250 });
      },
      focus(id: string) {
        void flow.fitView({ nodes: [{ id }], padding: 0.6, maxZoom: 1.15, duration: 400 });
      },
      positions() {
        const result: Record<string, Point> = {};
        for (const node of flow.getNodes()) result[node.id] = { x: node.position.x, y: node.position.y };
        return result;
      },
    };
    return () => {
      apiRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiRef, tables, links, flow]);

  const miniMapColors = useMemo(
    () => ({ node: tokenColor("--qf-chart-2"), selected: tokenColor("--qf-brand"), mask: theme === "dark" ? "rgba(20, 17, 15, 0.65)" : "rgba(242, 242, 240, 0.65)", bg: tokenColor("--qf-surface") }),
    [theme],
  );

  return (
    <div className={cn("relative h-full min-h-0 w-full", className)}>
      <ReactFlow<TableFlowNode, Edge>
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        onNodesChange={onNodesChange}
        onNodeDragStop={(_, node) => dragged.current.add(node.id)}
        onNodeClick={(_, node) => onSelect?.(node.id)}
        onPaneClick={() => onSelect?.(null)}
        colorMode={theme}
        fitView
        fitViewOptions={{ padding: FIT_PADDING, maxZoom: 1.1 }}
        minZoom={0.15}
        maxZoom={2}
        nodesConnectable={false}
        nodesFocusable={false}
        edgesFocusable={false}
        elementsSelectable={false}
        deleteKeyCode={null}
        aria-label={ariaLabel ?? "Entity relationship diagram"}
        style={{ background: "transparent" }}
      >
        <Background variant={BackgroundVariant.Dots} gap={20} size={1.4} color={tokenColor("--qf-line-strong")} />
        <Controls showInteractive={false} position="bottom-left" className="!overflow-hidden !rounded-xl !shadow-soft !ring-1 !ring-line" />
        {showMiniMap && (
          <MiniMap
            pannable
            zoomable
            position="bottom-right"
            ariaLabel="Diagram overview"
            bgColor={miniMapColors.bg}
            maskColor={miniMapColors.mask}
            nodeColor={(node) => (node.selected ? miniMapColors.selected : miniMapColors.node)}
            nodeBorderRadius={8}
            className="!overflow-hidden !rounded-xl !shadow-soft !ring-1 !ring-line"
            style={{ width: 160, height: 110 }}
          />
        )}
      </ReactFlow>
      {children}
    </div>
  );
}

/** Tables as nodes (columns, PK/FK markers), relationships as labelled edges, auto layout, zoom/pan/minimap. */
export function SchemaDiagram(props: SchemaDiagramProps) {
  return (
    <ReactFlowProvider>
      <DiagramInner {...props} />
    </ReactFlowProvider>
  );
}
