import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { CornerDownLeft, Eye, MessageSquareText, Moon, Search, Sun, Table2 } from "lucide-react";
import { cn, KeyHint, Modal } from "@/components";
import type { SchemaTable } from "@/lib/api/types";
import { openInAsk } from "@/lib/handoff";
import { allTables, useSchema } from "@/lib/schema";
import { useTheme } from "@/lib/theme";
import { useWorkspace } from "@/lib/workspace";
import { NAV_PAGES } from "./navigation";

interface PaletteItem {
  id: string;
  group: "Ask" | "Pages" | "Tables" | "Actions";
  label: string;
  description?: string;
  icon: ReactNode;
  run(): void;
}

const MAX_TABLES = 12;

function matches(needle: string, ...haystacks: (string | undefined)[]): boolean {
  if (!needle) return true;
  const words = needle.split(/\s+/).filter(Boolean);
  const text = haystacks.filter(Boolean).join(" ").toLowerCase();
  return words.every((word) => text.includes(word));
}

/** Ctrl/Cmd+K search over pages, tables of the active database, and a few actions. */
export function CommandPalette({ open, onClose }: { open: boolean; onClose(): void }) {
  const navigate = useNavigate();
  const { connectionId, connection } = useWorkspace();
  const { theme, toggleTheme } = useTheme();
  const schema = useSchema(open ? connectionId : null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listId = useId();
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActive(0);
    }
  }, [open]);

  const needle = query.trim().toLowerCase();

  const items = useMemo<PaletteItem[]>(() => {
    const out: PaletteItem[] = [];
    const go = (to: string) => () => {
      onClose();
      navigate(to);
    };

    let ask: PaletteItem | null = null;
    if (needle.length >= 3 && connection) {
      const text = query.trim();
      ask = {
        id: "ask",
        group: "Ask",
        label: `Ask: "${text.length > 60 ? `${text.slice(0, 60)}…` : text}"`,
        description: "Opens Ask QueryFlow with this question. You check the query before it runs.",
        icon: <MessageSquareText />,
        run: () => {
          onClose();
          openInAsk(navigate, { prompt: text });
        },
      };
      // A sentence reads like a question: offer Ask first. A single word is more likely a page or table.
      if (text.split(/\s+/).length >= 3) out.push(ask);
    }

    for (const page of NAV_PAGES) {
      if (matches(needle, page.label, page.description, page.keywords)) {
        out.push({ id: `page:${page.to}`, group: "Pages", label: page.label, description: page.description, icon: page.icon, run: go(page.to) });
      }
    }

    const tables: SchemaTable[] = allTables(schema.data).filter((t) => matches(needle, t.name, t.qualified_name, t.comment ?? undefined));
    for (const table of tables.slice(0, needle ? MAX_TABLES : 6)) {
      out.push({
        id: `table:${table.qualified_name}`,
        group: "Tables",
        label: table.schema === "public" ? table.name : table.qualified_name,
        description: `${table.kind === "view" ? "View" : "Table"} · ${table.columns.length} columns${table.comment ? ` · ${table.comment}` : ""}`,
        icon: table.kind === "view" ? <Eye /> : <Table2 />,
        run: go(`/data/${encodeURIComponent(table.schema)}/${encodeURIComponent(table.name)}`),
      });
    }

    const themeLabel = theme === "dark" ? "Switch to light theme" : "Switch to dark theme";
    if (matches(needle, themeLabel, "theme dark light mode appearance")) {
      out.push({
        id: "theme",
        group: "Actions",
        label: themeLabel,
        icon: theme === "dark" ? <Sun /> : <Moon />,
        run: () => {
          toggleTheme();
          onClose();
        },
      });
    }
    if (ask && !out.includes(ask)) out.push(ask);
    return out;
  }, [needle, query, connection, schema.data, theme, toggleTheme, navigate, onClose]);

  useEffect(() => {
    setActive((prev) => Math.min(prev, Math.max(0, items.length - 1)));
  }, [items.length]);

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((i) => (items.length ? (i + 1) % items.length : 0));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((i) => (items.length ? (i - 1 + items.length) % items.length : 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      items[active]?.run();
    }
  }

  const activeId = items[active] ? `${listId}-${active}` : undefined;
  let lastGroup: string | null = null;

  return (
    <Modal open={open} onClose={onClose} title="Search QueryFlow" description="Jump to a page or a table, or start a question." size="md">
      <div className="relative">
        <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" aria-hidden="true" />
        <input
          data-autofocus=""
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={activeId}
          aria-autocomplete="list"
          aria-label="Search pages and tables"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
          placeholder="Type a page, a table name or a question…"
          className="qf-field h-12 rounded-2xl pl-11 text-[15px]"
          autoComplete="off"
          spellCheck={false}
        />
      </div>

      <ul id={listId} ref={listRef} role="listbox" aria-label="Results" className="mt-3 max-h-[min(55vh,420px)] overflow-y-auto">
        {items.length === 0 && (
          <li className="px-3 py-8 text-center text-sm text-muted" role="presentation">
            Nothing matches "{query.trim()}". Try a table name such as "students", or a page such as "history".
          </li>
        )}
        {items.map((item, index) => {
          const header = item.group !== lastGroup ? item.group : null;
          lastGroup = item.group;
          return (
            <li key={item.id} role="presentation">
              {header && <p className="px-3 pb-1 pt-3 text-2xs font-semibold uppercase tracking-wider text-subtle first:pt-1">{header}</p>}
              <div
                id={`${listId}-${index}`}
                data-index={index}
                role="option"
                aria-selected={index === active}
                onMouseMove={() => setActive(index)}
                onClick={() => item.run()}
                className={cn(
                  "flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5",
                  index === active ? "bg-accent-soft" : "hover:bg-sunken",
                )}
              >
                <span
                  className={cn(
                    "flex h-8 w-8 shrink-0 items-center justify-center rounded-full [&>svg]:h-4 [&>svg]:w-4",
                    index === active ? "bg-brand-solid text-brand-fg" : "bg-sunken text-muted ring-1 ring-line",
                  )}
                  aria-hidden="true"
                >
                  {item.icon}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-fg">{item.label}</span>
                  {item.description && <span className="block truncate text-xs text-muted">{item.description}</span>}
                </span>
                {index === active && <CornerDownLeft className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />}
              </div>
            </li>
          );
        })}
      </ul>

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line pt-3 text-xs text-muted">
        <span className="inline-flex items-center gap-1.5">
          <KeyHint keys={["↑", "↓"]} /> move
        </span>
        <span className="inline-flex items-center gap-1.5">
          <KeyHint keys={["Enter"]} /> open
        </span>
        <span className="inline-flex items-center gap-1.5">
          <KeyHint keys={["Esc"]} /> close
        </span>
        {schema.isLoading && <span className="ml-auto">Loading tables…</span>}
      </div>
    </Modal>
  );
}
