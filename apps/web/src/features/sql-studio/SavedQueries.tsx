import { useEffect, useId, useMemo, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bookmark, FolderOpen, Pencil, Search, Tag, Trash2 } from "lucide-react";
import { Badge, Button, CodeBlock, Drawer, EmptyState, ErrorBanner, ErrorState, Field, IconButton, Input, Modal, SkeletonRows, Textarea, cn, useToast } from "@/components";
import type { ApiError } from "@/lib/api/client";
import { createSavedQuery, deleteSavedQuery, listSavedQueries, updateSavedQuery } from "@/lib/api/endpoints";
import type { SavedQuery } from "@/lib/api/types";
import { formatRelativeTime, truncateText } from "@/lib/format";
import { useDebouncedValue } from "@/lib/hooks";
import { useAuth } from "@/lib/auth";
import { useWorkspace } from "@/lib/workspace";

const NAME_MAX = 120;
const DESCRIPTION_MAX = 500;
const TAG_MAX = 30;
const TAGS_MAX = 10;

export function savedQueriesKey(workspaceId: string): unknown[] {
  return ["saved-queries", workspaceId];
}

function parseTags(text: string): string[] {
  const seen = new Set<string>();
  for (const part of text.split(",")) {
    const tag = part.trim().toLowerCase();
    if (tag) seen.add(tag);
  }
  return [...seen];
}

function tagsError(tags: string[]): string | null {
  if (tags.length > TAGS_MAX) return `At most ${TAGS_MAX} tags.`;
  const long = tags.find((t) => t.length > TAG_MAX);
  return long ? `Tag "${truncateText(long, 20)}" is longer than ${TAG_MAX} characters.` : null;
}

// ---- Save / edit dialog ------------------------------------------------------------------------

export interface SaveQueryModalProps {
  open: boolean;
  onClose(): void;
  /** "create" saves `sql` as a new query; "edit" changes name, description and tags of `existing`. */
  mode: "create" | "edit";
  sql?: string;
  defaultName?: string;
  existing?: SavedQuery | null;
  onSaved(query: SavedQuery): void;
}

export function SaveQueryModal({ open, onClose, mode, sql, defaultName, existing, onSaved }: SaveQueryModalProps) {
  const { workspace, connectionId } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const formId = useId();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [tagText, setTagText] = useState("");
  const [touched, setTouched] = useState(false);

  const save = useMutation<SavedQuery, ApiError, void>({
    mutationFn: () => {
      const body = { name: name.trim(), description: description.trim() || null, tags: parseTags(tagText) };
      if (mode === "edit" && existing) return updateSavedQuery(existing.id, body);
      return createSavedQuery({ ...body, workspace_id: workspace.id, connection_id: connectionId, sql_text: sql ?? "" });
    },
    onSuccess: (query) => {
      void queryClient.invalidateQueries({ queryKey: savedQueriesKey(workspace.id) });
      toast.success(mode === "edit" ? `Updated "${query.name}".` : `Saved "${query.name}".`);
      onSaved(query);
    },
  });

  useEffect(() => {
    if (!open) return;
    setName(mode === "edit" && existing ? existing.name : (defaultName ?? ""));
    setDescription(mode === "edit" && existing ? (existing.description ?? "") : "");
    setTagText(mode === "edit" && existing ? existing.tags.join(", ") : "");
    setTouched(false);
    save.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode, existing?.id]);

  const tags = parseTags(tagText);
  const nameError = !name.trim() ? "Enter a name." : name.trim().length > NAME_MAX ? `At most ${NAME_MAX} characters.` : null;
  const descriptionError = description.trim().length > DESCRIPTION_MAX ? `At most ${DESCRIPTION_MAX} characters.` : null;
  const tagError = tagsError(tags);
  const valid = !nameError && !descriptionError && !tagError;

  function submit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (valid && !save.isPending) save.mutate();
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      dismissable={!save.isPending}
      title={mode === "edit" ? "Edit saved query" : "Save query"}
      description={mode === "edit" ? "Change the name, description or tags. The SQL itself stays the same." : "Saves this SQL for everyone in the workspace. It's checked again every time someone runs it."}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form={formId} loading={save.isPending}>
            {mode === "edit" ? "Save changes" : "Save query"}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} className="space-y-3" noValidate>
        <ErrorBanner error={save.error} />
        <Field label="Name" htmlFor={`${formId}-name`} required error={touched ? nameError : null}>
          <Input id={`${formId}-name`} data-autofocus="" value={name} maxLength={NAME_MAX + 10} onChange={(e) => setName(e.target.value)} invalid={touched && !!nameError} placeholder="Top CSE students" autoComplete="off" />
        </Field>
        <Field label="Description" htmlFor={`${formId}-desc`} error={descriptionError} hint="Optional. What question does this query answer?">
          <Textarea id={`${formId}-desc`} rows={2} value={description} onChange={(e) => setDescription(e.target.value)} invalid={!!descriptionError} />
        </Field>
        <Field label="Tags" htmlFor={`${formId}-tags`} error={tagError} hint={`Optional. Separate with commas; up to ${TAGS_MAX}.`}>
          <Input id={`${formId}-tags`} value={tagText} onChange={(e) => setTagText(e.target.value)} invalid={!!tagError} placeholder="students, cse" autoComplete="off" />
        </Field>
        {tags.length > 0 && !tagError && (
          <div className="flex flex-wrap gap-1" aria-label="Tags to save">
            {tags.map((tag) => (
              <Badge key={tag} icon={<Tag />}>
                {tag}
              </Badge>
            ))}
          </div>
        )}
        {mode === "create" && sql !== undefined && (
          <div>
            <p className="mb-1 text-xs font-medium text-muted">SQL that will be saved</p>
            <CodeBlock code={sql} language="sql" maxHeight={140} copyable={false} />
          </div>
        )}
      </form>
    </Modal>
  );
}

// ---- Drawer --------------------------------------------------------------------------------------

export interface SavedQueriesDrawerProps {
  open: boolean;
  onClose(): void;
  onOpen(query: SavedQuery): void;
  /** A saved query was renamed / re-tagged, or deleted, so open tabs can follow. */
  onChanged(query: SavedQuery): void;
  onDeleted(id: string): void;
}

export function SavedQueriesDrawer({ open, onClose, onOpen, onChanged, onDeleted }: SavedQueriesDrawerProps) {
  const { workspace, can } = useWorkspace();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [search, setSearch] = useState("");
  const [tag, setTag] = useState<string | null>(null);
  const [editing, setEditing] = useState<SavedQuery | null>(null);
  const [deleting, setDeleting] = useState<SavedQuery | null>(null);
  const debouncedSearch = useDebouncedValue(search.trim(), 300);

  const list = useQuery<SavedQuery[], ApiError>({
    queryKey: [...savedQueriesKey(workspace.id), { search: debouncedSearch, tag }],
    queryFn: async () => (await listSavedQueries({ workspace_id: workspace.id, search: debouncedSearch || undefined, tag: tag ?? undefined })).items,
    enabled: open,
    placeholderData: (previous) => previous,
  });

  // Tag chips come from the unfiltered list so a filter never hides the other tags.
  const all = useQuery<SavedQuery[], ApiError>({
    queryKey: [...savedQueriesKey(workspace.id), { search: "", tag: null }],
    queryFn: async () => (await listSavedQueries({ workspace_id: workspace.id })).items,
    enabled: open,
  });
  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const query of all.data ?? []) for (const t of query.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [all.data]);

  useEffect(() => {
    if (tag && all.data && !allTags.some(([t]) => t === tag)) setTag(null);
  }, [tag, all.data, allTags]);

  const remove = useMutation<void, ApiError, SavedQuery>({
    mutationFn: (query) => deleteSavedQuery(query.id),
    onSuccess: (_void, query) => {
      void queryClient.invalidateQueries({ queryKey: savedQueriesKey(workspace.id) });
      toast.success(`Deleted "${query.name}".`);
      onDeleted(query.id);
      setDeleting(null);
    },
  });

  const items = list.data ?? [];
  const filtered = debouncedSearch !== "" || tag !== null;
  const canManage = (query: SavedQuery) => can.admin || (can.edit && !!user && query.owner?.id === user.id);

  return (
    <>
      <Drawer open={open} onClose={onClose} title="Saved queries" description={`Shared with everyone in ${workspace.name}. Opening one puts its SQL in a new tab; nothing runs until you press Run.`} widthClassName="max-w-xl">
        <div className="space-y-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" aria-hidden="true" />
            <Input data-autofocus="" type="search" aria-label="Search saved queries" placeholder="Search by name, description or SQL" className="rounded-full pl-10" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>

          {allTags.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by tag">
              <button
                type="button"
                aria-pressed={tag === null}
                onClick={() => setTag(null)}
                className={cn("rounded-full border px-3 py-1 text-xs font-medium", tag === null ? "border-accent/30 bg-accent-soft text-accent" : "border-line-strong bg-surface text-muted hover:bg-sunken")}
              >
                All
              </button>
              {allTags.map(([name, count]) => (
                <button
                  key={name}
                  type="button"
                  aria-pressed={tag === name}
                  onClick={() => setTag(tag === name ? null : name)}
                  className={cn("rounded-full border px-3 py-1 text-xs font-medium", tag === name ? "border-accent/30 bg-accent-soft text-accent" : "border-line-strong bg-surface text-muted hover:bg-sunken")}
                >
                  {name} <span className="opacity-70">{count}</span>
                </button>
              ))}
            </div>
          )}

          {list.isLoading ? (
            <SkeletonRows rows={5} />
          ) : list.isError ? (
            <ErrorState error={list.error} onRetry={() => void list.refetch()} />
          ) : items.length === 0 ? (
            filtered ? (
              <EmptyState
                icon={<Search />}
                title="No saved queries match"
                description="Try a different search or clear the tag filter."
                action={
                  <Button size="sm" onClick={() => { setSearch(""); setTag(null); }}>
                    Clear filters
                  </Button>
                }
              />
            ) : (
              <EmptyState
                icon={<Bookmark />}
                title="No saved queries yet"
                description={can.edit ? "Write a query, then choose Save to keep it for everyone in the workspace." : "Nobody in this workspace has saved a query yet. Editors, admins and owners can save queries."}
                action={
                  <Button size="sm" onClick={onClose}>
                    Back to the editor
                  </Button>
                }
              />
            )
          ) : (
            <ul className={cn("space-y-2", list.isFetching && "opacity-70")} aria-label="Saved queries" aria-busy={list.isFetching}>
              {items.map((query) => (
                <li key={query.id} className="rounded-2xl bg-surface p-4 shadow-soft ring-1 ring-line">
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-sm font-medium text-fg">{query.name}</p>
                      {query.description && <p className="mt-0.5 break-words text-xs text-muted">{query.description}</p>}
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5">
                      {canManage(query) && (
                        <>
                          <IconButton size="sm" label={`Rename or edit ${query.name}`} onClick={() => setEditing(query)}>
                            <Pencil aria-hidden="true" />
                          </IconButton>
                          <IconButton size="sm" label={`Delete ${query.name}`} onClick={() => { remove.reset(); setDeleting(query); }}>
                            <Trash2 aria-hidden="true" />
                          </IconButton>
                        </>
                      )}
                      <Button size="sm" variant="primary" icon={<FolderOpen />} onClick={() => onOpen(query)} aria-label={`Open ${query.name}`}>
                        Open
                      </Button>
                    </div>
                  </div>
                  <pre className="mt-2.5 max-h-16 overflow-hidden whitespace-pre-wrap break-words rounded-lg bg-sunken px-2.5 py-1.5 font-mono text-2xs leading-4 text-muted">{truncateText(query.sql_text, 260)}</pre>
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {query.tags.map((t) => (
                      <button key={t} type="button" onClick={() => setTag(t)} title={`Filter by tag ${t}`} className="rounded-full">
                        <Badge icon={<Tag />} tone={tag === t ? "accent" : "neutral"}>
                          {t}
                        </Badge>
                      </button>
                    ))}
                    <span className="ml-auto text-2xs text-muted">
                      {query.owner ? `${query.owner.display_name} · ` : ""}updated {formatRelativeTime(query.updated_at)}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Drawer>

      <SaveQueryModal
        open={editing !== null}
        mode="edit"
        existing={editing}
        onClose={() => setEditing(null)}
        onSaved={(query) => {
          setEditing(null);
          onChanged(query);
        }}
      />

      <Modal
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        dismissable={!remove.isPending}
        size="sm"
        title="Delete saved query?"
        description={deleting ? `"${deleting.name}" will be removed for everyone in the workspace, and this can't be undone. Tabs that already have it open keep their SQL.` : undefined}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleting(null)} disabled={remove.isPending}>
              Cancel
            </Button>
            <Button variant="danger" loading={remove.isPending} onClick={() => deleting && remove.mutate(deleting)}>
              Delete
            </Button>
          </>
        }
      >
        <ErrorBanner error={remove.error} />
      </Modal>
    </>
  );
}
