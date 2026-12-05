import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Bookmark, Plus, X } from "lucide-react";
import { cn } from "@/components";
import type { StudioTab } from "./state";

export interface EditorTabsProps {
  tabs: StudioTab[];
  activeId: string;
  canAdd: boolean;
  /** Tab ids with a query in flight (shows a pulse). */
  busyIds: Set<string>;
  onSelect(id: string): void;
  onAdd(): void;
  onClose(id: string): void;
  onRename(id: string, title: string): void;
}

/** Editor tab strip: arrow keys move, F2 or double-click renames, Delete or the X closes, middle-click closes. */
export function EditorTabs({ tabs, activeId, canAdd, busyIds, onSelect, onAdd, onClose, onRename }: EditorTabsProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editingId) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editingId]);

  useEffect(() => {
    refs.current[activeId]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId]);

  function startRename(tab: StudioTab) {
    setDraft(tab.title);
    setEditingId(tab.id);
  }

  function commitRename() {
    if (editingId && draft.trim()) onRename(editingId, draft);
    const id = editingId;
    setEditingId(null);
    if (id) window.requestAnimationFrame(() => refs.current[id]?.focus());
  }

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, tab: StudioTab, index: number) {
    let next = -1;
    if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = tabs.length - 1;
    else if (event.key === "F2") {
      event.preventDefault();
      startRename(tab);
      return;
    } else if (event.key === "Delete") {
      event.preventDefault();
      onClose(tab.id);
      return;
    }
    if (next < 0) return;
    event.preventDefault();
    const target = tabs[next];
    if (!target) return;
    onSelect(target.id);
    refs.current[target.id]?.focus();
  }

  return (
    <div className="flex min-w-0 flex-1 items-center gap-1.5">
      <div role="tablist" aria-label="Editor tabs" className="flex min-w-0 items-center gap-1 overflow-x-auto overflow-y-hidden rounded-full bg-sunken p-1 ring-1 ring-line/70 [scrollbar-width:none]">
        {tabs.map((tab, index) => {
          const selected = tab.id === activeId;
          const dirty = tab.savedQueryId !== undefined && tab.savedSql !== undefined && tab.savedSql !== tab.sql;
          return (
            <div
              key={tab.id}
              className={cn(
                "group relative flex h-8 shrink-0 items-center rounded-full text-sm transition-colors",
                selected ? "bg-surface font-medium text-fg shadow-soft" : "text-muted hover:bg-surface/70 hover:text-fg",
              )}
              onAuxClick={(event) => {
                if (event.button === 1) {
                  event.preventDefault();
                  onClose(tab.id);
                }
              }}
            >
              {editingId === tab.id ? (
                <input
                  ref={inputRef}
                  aria-label="Tab name"
                  value={draft}
                  maxLength={80}
                  onChange={(e) => setDraft(e.target.value)}
                  onBlur={commitRename}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      commitRename();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      const id = editingId;
                      setEditingId(null);
                      window.requestAnimationFrame(() => refs.current[id]?.focus());
                    }
                    e.stopPropagation();
                  }}
                  className="qf-field mx-1 h-7 w-36 rounded-full px-2.5 py-0 text-xs"
                />
              ) : (
                <button
                  ref={(el) => {
                    refs.current[tab.id] = el;
                  }}
                  type="button"
                  role="tab"
                  id={`studio-tab-${tab.id}`}
                  aria-selected={selected}
                  aria-controls="studio-editor-panel"
                  tabIndex={selected ? 0 : -1}
                  title={`${tab.title}${dirty ? " (unsaved changes)" : ""}. Double-click or press F2 to rename.`}
                  onClick={() => onSelect(tab.id)}
                  onDoubleClick={() => startRename(tab)}
                  onKeyDown={(e) => onTabKeyDown(e, tab, index)}
                  className="flex h-full max-w-[13rem] items-center gap-1.5 rounded-full pl-3.5 pr-1"
                >
                  {tab.savedQueryId && <Bookmark className={cn("h-3 w-3 shrink-0", selected ? "text-accent" : "text-subtle")} aria-hidden="true" />}
                  <span className="truncate">{tab.title}</span>
                  {busyIds.has(tab.id) ? (
                    <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-brand" role="img" aria-label="Running" />
                  ) : dirty ? (
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-warning" role="img" aria-label="Unsaved changes" />
                  ) : null}
                </button>
              )}
              <button
                type="button"
                aria-label={`Close ${tab.title}`}
                title="Close tab"
                tabIndex={selected ? 0 : -1}
                onClick={() => onClose(tab.id)}
                className={cn(
                  "mr-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-subtle hover:bg-sunken hover:text-fg",
                  selected ? "opacity-100" : "opacity-0 focus:opacity-100 group-hover:opacity-100",
                )}
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>
      <button
        type="button"
        aria-label="New tab"
        title={canAdd ? "New tab" : "You have the most tabs allowed. Close one first."}
        disabled={!canAdd}
        onClick={onAdd}
        className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-line bg-surface text-fg shadow-soft hover:bg-sunken disabled:cursor-not-allowed disabled:opacity-50"
      >
        <Plus className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}
