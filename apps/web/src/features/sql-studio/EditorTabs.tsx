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
    <div className="flex min-w-0 flex-1 items-end">
      <div role="tablist" aria-label="Editor tabs" className="flex min-w-0 items-end overflow-x-auto overflow-y-hidden">
        {tabs.map((tab, index) => {
          const selected = tab.id === activeId;
          const dirty = tab.savedQueryId !== undefined && tab.savedSql !== undefined && tab.savedSql !== tab.sql;
          return (
            <div
              key={tab.id}
              className={cn(
                "group relative flex h-9 shrink-0 items-center border-r border-line text-sm",
                selected ? "bg-surface text-fg" : "bg-transparent text-muted hover:bg-surface/60 hover:text-fg",
              )}
              onAuxClick={(event) => {
                if (event.button === 1) {
                  event.preventDefault();
                  onClose(tab.id);
                }
              }}
            >
              {selected && <span className="absolute inset-x-0 top-0 h-0.5 bg-accent" aria-hidden="true" />}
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
                  className="qf-field mx-1.5 h-6 w-36 px-1.5 py-0 text-xs"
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
                  title={`${tab.title}${dirty ? " (unsaved changes)" : ""} - double-click or F2 to rename`}
                  onClick={() => onSelect(tab.id)}
                  onDoubleClick={() => startRename(tab)}
                  onKeyDown={(e) => onTabKeyDown(e, tab, index)}
                  className="flex h-full max-w-[13rem] items-center gap-1.5 pl-3 pr-1 outline-offset-[-2px]"
                >
                  {tab.savedQueryId && <Bookmark className="h-3 w-3 shrink-0 text-subtle" aria-hidden="true" />}
                  <span className="truncate">{tab.title}</span>
                  {busyIds.has(tab.id) ? (
                    <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-accent" aria-label="Running" />
                  ) : dirty ? (
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-warning" aria-label="Unsaved changes" />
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
                  "mr-1 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-subtle hover:bg-sunken hover:text-fg",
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
        title={canAdd ? "New tab" : "Tab limit reached; close a tab first"}
        disabled={!canAdd}
        onClick={onAdd}
        className="ml-1 inline-flex h-9 w-8 shrink-0 items-center justify-center rounded-md text-muted hover:bg-sunken hover:text-fg disabled:cursor-not-allowed disabled:opacity-50"
      >
        <Plus className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}
