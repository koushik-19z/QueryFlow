# QueryFlow web app (`apps/web`)

React 18 + TypeScript (strict) + Vite 5 + Tailwind 3. The browser talks only to the QueryFlow API under `/api/v1`;
it never holds a database credential and never decides whether SQL is safe. Every safety decision shown in the UI is
the server's answer rendered as-is.

## Commands

Run from `apps/web` (Node 20 or newer).

| Command | What it does |
| --- | --- |
| `npm install` | Install dependencies. |
| `npm run dev` | Vite dev server on port 5173. `/api` is proxied to `QF_API_PROXY` (default `http://127.0.0.1:8000`). |
| `npm run typecheck` | `tsc --noEmit`. |
| `npm run build` | Typecheck, then production build into `dist/`. |
| `npm run preview` | Serve `dist/` locally. |

Local demo accounts created by the API seed (test values, local only): `demo@queryflow.test` / `demo-password-123`
(owner) and `viewer@queryflow.test` / `viewer-password-123` (viewer). The login page has a "Use demo account" button.

Build note: `package.json` overrides `rollup` with `@rollup/wasm-node` (same version). Some Windows machines block
unsigned native `.node` binaries through Application Control; the WASM build of Rollup has no native binary and
produces identical output. Remove the override if you want the faster native build and your machine allows it.

Monaco and its worker are bundled from `node_modules` (no CDN), so the app works offline.

## Layout

```
src/
  main.tsx, index.css         entry, design tokens (CSS variables --qf-*), .qf-field / .qf-link / .qf-kbd
  app/                        App, providers, router, AppShell, ErrorBoundary, DevGallery (dev only)
  components/                 design system + shared domain components (import from "@/components")
  lib/api/                    types.ts (docs/API.md section 7), client.ts, endpoints.ts
  lib/                        auth, workspace, schema, hooks, handoff, theme, format, csv, monaco, queryClient
  features/<name>/index.tsx   one lazily loaded page per feature (default export)
```

`@/` is an alias for `src/`.

## Routes

The router (`src/app/router.tsx`) is owned by the shell. Each feature is mounted with a trailing `/*`, so a feature
may declare its own nested `<Routes>` inside its `index.tsx` without touching the router.

| Path | Feature folder | Notes |
| --- | --- | --- |
| `/login`, `/register` | `features/auth` | Public. Signed-in users are redirected to where they came from. |
| `/` | `features/home` | |
| `/ask/*` | `features/ask` | Reads `useAskHandoff()` for a pre-filled prompt. |
| `/image-to-sql/*` | `features/image-to-sql` | `/image` redirects here. `?proposal=<id>` opens an existing proposal for editing. |
| `/studio/*` | `features/sql-studio` | Reads `useStudioHandoff()` for SQL sent from other pages. |
| `/data/*` | `features/data-browser` | Canonical table URL is `/data/<schema>/<table>`. `/data/public.students` redirects to it. |
| `/builder/*` | `features/query-builder` | |
| `/import/*` | `features/import` | |
| `/erd/*` | `features/erd` | |
| `/history`, `/history/:runId` | `features/history` | `?tab=audit` shows the audit log. `:runId` opens the run drawer. |
| `/approvals`, `/approvals/:approvalId` | `features/approvals` | `?tab=proposals&proposal=<id>` opens a schema proposal. |
| `/connections` | `features/connections` | |
| `/settings` | `features/settings` | `?tab=members`. |
| `/dev/components` | `app/DevGallery.tsx` | Development builds only; not present in `dist/`. |

Every route except `/login` and `/register` requires a session and renders inside `AppShell`, an error boundary
(reset on path change) and a `Suspense` fallback.

## Rules for feature code

1. Edit only your own `src/features/<name>/` folder. `index.tsx` must keep a default export of the page component.
   Do not edit the router, the shell, `components/` or `lib/`; ask the shell owner for a change instead.
2. Call the API only through `@/lib/api/endpoints` (or `api.*` from `@/lib/api/client`). Never call `fetch` directly,
   never read or write the token, never build an `Authorization` header.
3. Get the active workspace and connection from `useWorkspace()`. Do not read `localStorage` for them. Every query
   key that depends on them must include `workspace.id` or `connectionId` so switching refetches.
4. SQL safety is the server's decision. Call `validateSql` and render the result with `ValidationPanel`; never
   classify or allow SQL in the browser. SQL arriving from another page (`useStudioHandoff`) must be validated again
   before any run, and mutations are never auto-run.
5. Use the shared components below rather than re-implementing them: `SqlEditor`, `ResultGrid`, `SchemaTree`,
   `ValidationPanel` / `PolicyChecks`, `ApprovalModal`, `Modal`, `Drawer`, `Table`, `ErrorState` / `ErrorBanner`,
   `EmptyState`, `LoadingBlock`.
6. Every async surface needs a loading state, an error state (pass the caught error object to `ErrorState`,
   `ErrorBanner` or `toast.error`; they understand `ApiError` and show the code, policy violations and request id),
   and an empty state.
7. Gate controls with `can.edit` / `can.approve` / `can.admin` from `useWorkspace()` or `<RoleGate min="editor">`.
   This is for presentation only; the server enforces roles.
8. Style with Tailwind token classes (`bg-surface`, `bg-canvas`, `text-fg`, `text-muted`, `text-subtle`,
   `border-line`, `text-accent`, `bg-accent-soft`, `text-danger`, `bg-danger-soft`, `text-success`, `text-warning`).
   Do not hard-code colours; both themes come from the tokens in `index.css`.
9. Wrap a scrolling page in `<Page>` with a `<PageHeader>`. A full-height workbench (studio, builder, ERD) uses
   `<div className="flex h-full min-h-0 flex-col">` instead; the shell gives the page area a fixed height.
10. Set the tab title with `useDocumentTitle("SQL Studio")`.
11. To send a user to another feature, use `openInStudio(navigate, { sql, title })` or
    `openInAsk(navigate, { prompt })` from `@/lib/handoff`. The payload travels in router state, not in the URL.
12. After a mutation changes server data, invalidate the matching query keys (listed below), for example
    `["approvals", workspace.id]` after creating an approval so the sidebar badge updates.

## API layer

```ts
import { api, ApiError, isApiError, errorMessage } from "@/lib/api/client";
import * as endpoints from "@/lib/api/endpoints";   // one typed function per route in docs/API.md
import type { PolicyResult, QueryResult } from "@/lib/api/types";
```

- `api.get/post/put/patch/delete<T>(path, body?, { signal, params })`, `api.upload<T>(path, formData)`,
  `api.blob(path)`, `api.blobWithHeaders(path)`. Paths are relative to `/api/v1`.
- Failures throw `ApiError { status, code, message, details }`. Network failures use code `NETWORK_ERROR`.
- A 401 on any call other than a failed login clears the session and returns the user to `/login`.
- `types.ts` mirrors `docs/API.md` section 7. Change the contract document first, then this file.

## Hooks and context

| Import | Returns |
| --- | --- |
| `useAuth()` from `@/lib/auth` | `{ user, isAuthenticated, isLoading, login, register, logout, sessionExpired, bootError, retryBoot }` |
| `useWorkspace()` from `@/lib/workspace` | `{ workspaces, workspace, role, connections, connection, connectionId, setWorkspaceId, setConnectionId, can: { edit, approve, admin }, connectionsLoading, connectionsError }` |
| `roleAtLeast(role, min)` from `@/lib/workspace` | boolean |
| `useSchema(connectionId)` from `@/lib/hooks` | TanStack query of `SchemaSnapshot`, key `["schema", connectionId]` |
| `useRefreshSchema()` | mutation; `mutate(connectionId)` re-introspects and updates the cache |
| `allTables(snapshot)`, `findTable(snapshot, qualifiedName)`, `sqlTableName(table)` from `@/lib/schema` | helpers |
| `useMe()`, `useSettings()`, `useTargets()`, `useMembers(workspaceId)`, `useConnectionHealth(id)`, `useReadiness()` | queries |
| `useDebouncedValue(value, ms)`, `useDocumentTitle(title)` | utilities |
| `useToast()` from `@/components` | `{ success, error, info }`; `error` accepts a string or any caught error |
| `useTheme()` from `@/lib/theme` | `{ theme, setTheme, toggleTheme }` |
| `useStudioHandoff()`, `useAskHandoff()` from `@/lib/handoff` | the payload of this navigation, once; `null` otherwise |

Query keys in use: `["me"]`, `["workspaces"]`, `["connections", workspaceId]`, `["schema", connectionId]`,
`["connection-health", connectionId]`, `["settings"]`, `["targets"]`, `["members", workspaceId]`, `["readiness"]`,
`["history", workspaceId, ...]`, `["history", "run", runId]`, `["audit-events", workspaceId, params]`,
`["approvals", workspaceId, ...]`, `["approvals", "detail", id]`, `["proposals", workspaceId, ...]`,
`["proposals", "detail", id]`. New feature keys should start with the feature name and include the workspace or
connection id.

Browser storage: `qf.token` (sessionStorage, the access token only), and in localStorage `qf.workspaceId`
(JSON map user id -> workspace id), `qf.connectionId` (JSON map workspace id -> connection id), `qf.theme`,
`qf.sidebarCollapsed`. Features that persist UI preferences should use a `qf.<feature>.` prefix and never store
SQL results or secrets.

## Shared components

All exported from `@/components`.

### SqlEditor

Monaco editor for PostgreSQL, loaded on demand. The parent element must have a height unless `height` is given.

| Prop | Type | Notes |
| --- | --- | --- |
| `value` | `string` | Controlled. |
| `onChange` | `(value: string) => void` | |
| `readOnly` | `boolean` | |
| `height` | `number \| string` | Default `"100%"`. |
| `snapshot` | `SchemaSnapshot` | Enables table, column and alias-aware autocomplete. |
| `markers` | `SqlEditorMarker[]` | `{ line, column, endLine?, endColumn?, message, severity }`, 1-based. |
| `onRun` | `(sql: string) => void` | Ctrl/Cmd+Enter; receives the selection if there is one, else the whole text. |
| `onFormat` | `() => void` | Shift+Alt+F. Call `formatSql` and set `value`. |
| `editorRef` | `MutableRefObject<SqlEditorHandle \| null>` | `insertText(text)`, `getSelectionOrValue()`, `focus()`. |
| `ariaLabel`, `className` | `string` | |

### ResultGrid

Virtualized grid for `QueryResult`-shaped data (tested with 50,000 rows).

| Prop | Type | Notes |
| --- | --- | --- |
| `columns` | `ResultColumn[]` | |
| `rows` | `unknown[][]` | |
| `rowCount` | `number` | Server row count; defaults to `rows.length`. |
| `truncated`, `truncationReason` | `boolean`, `"row_limit" \| "byte_limit" \| null` | Shows the truncation notice. |
| `durationMs` | `number` | |
| `loading`, `error` | `boolean`, `unknown` | |
| `exportFileName` | `string` | Enables CSV export of the rows shown (formula-injection safe). |
| `showChart` | `boolean` | Table / Chart toggle when a numeric column exists. Default `true`. |
| `onRowClick` | `(row, index) => void` | |
| `emptyMessage` | `string` | |
| `maxHeight` | `number \| string` | Default `440`. Pass `"100%"` inside a parent with a height. |

Header click sorts the rows shown in the browser (it says so); it does not re-query. Click a cell, then "Copy cell"
or Ctrl+C. `NULL` is rendered distinctly from an empty string.

### SchemaTree

| Prop | Type | Notes |
| --- | --- | --- |
| `snapshot` | `SchemaSnapshot \| undefined` | From `useSchema`. |
| `loading`, `error` | `boolean`, `unknown` | |
| `selected` | `string` | Qualified name to highlight, for example `public.students`. |
| `onSelectTable` | `(table: SchemaTable) => void` | Single click on a table. |
| `onInsertText` | `(text: string) => void` | Double-click (or Enter on a column) on a table or column name. |
| `onRefresh`, `refreshing` | `() => void`, `boolean` | Shows the refresh button. |
| `searchable` | `boolean` | Default `true`. |

### ValidationPanel, PolicyChecks, PolicyBadge

`<ValidationPanel policy={PolicyResult | null} loading error compact title actions />` renders the server's status,
statement type, risk, violations, warnings, checks and referenced tables. `PolicyChecks` is the list alone;
`PolicyBadge status="allowed" | "requires_approval" | "denied"` is the badge alone.

### ApprovalModal

The one confirmation surface for mutations, DDL and imports.

| Prop | Type | Notes |
| --- | --- | --- |
| `open`, `onClose` | | |
| `title` | `string` | "Request approval", "Approve mutation", ... |
| `sql` | `string` | Shown read-only. |
| `purpose` | `string` | The requester's purpose when reviewing. |
| `targetObjects` | `string[]` | |
| `affectedRows` | `number \| null` | `null` = unavailable, `undefined` = hidden. |
| `risk`, `riskReasons` | `RiskLevel`, `string[]` | |
| `confirmationPhrase` | `string \| null` | When set, confirm is disabled until typed (use the server's `confirmation_phrase`). |
| `requireReason`, `reasonLabel` | `boolean`, `string` | Required 3 to 500 character reason. |
| `confirmLabel`, `confirmTone` | `string`, `"primary" \| "danger"` | |
| `busy`, `error` | `boolean`, `unknown` | Pass the mutation's pending flag and error. |
| `onConfirm` | `({ reason, confirmationText }) => void` | |
| `onReject` | `({ reason }) => void` | Shows Reject; a reason is always required. |
| `children` | `ReactNode` | Extra preview (before-image grid, change list). |

### Primitives

`Button` (`variant`: primary, dark, secondary/outline, ghost, danger; `size`: sm, md, lg; `loading`; `icon`;
`iconRight`), `IconButton` (requires `label`; `variant`: ghost, circle, dark, primary; `size`: sm, md, lg), `Input`, `Textarea`, `Select` (`wrapperClassName` sets the width), `Checkbox`, `Label`, `Field`
(`label`, `htmlFor`, `hint`, `error`, `required`), `Card`, `SectionCard`, `Page`, `PageHeader`, `Badge`, `RiskBadge`, `StatusBadge`, `StatusPill`,
`Tabs` + `TabPanel`, `SegmentedControl`, `Modal`, `Drawer` (focus trap, Escape, focus return; mark the first control with
`data-autofocus`), `Dropdown`, `Tooltip`, `CodeBlock` (SQL highlighting, copy button), `Table`, `THead`, `TBody`,
`TR` (`onActivate`, `selected`), `TH`, `TD`, `Pagination`, `Spinner`, `LoadingBlock`, `Skeleton`, `SkeletonRows`,
`EmptyState`, `ErrorState`, `ErrorBanner`, `plainLanguage`, `RoleGate`, `cn`, plus the dashboard blocks below.

Formatting helpers live in `@/lib/format` (`formatDateTime`, `formatRelativeTime`, `formatDuration`, `formatNumber`,
`formatBytes`, `formatCell`, `qualifiedName`, `splitQualifiedName`, `pluralize`, `humanize`, `truncateText`,
`shortHash`, `isNumericType`) and CSV / clipboard helpers in `@/lib/csv` (`toCsv`, `downloadText`, `downloadBlob`,
`copyText`).

## Design system

Look: soft warm-gray canvas, white cards with large radii and almost no borders, pill-shaped controls, vivid
orange for the one main action and for charts, one warm dark-brown "feature" card per dashboard. Light theme is the
default for new visitors; the toggle (top bar, account menu, search palette) stores `qf.theme`. Font: Plus Jakarta
Sans (self-hosted via `@fontsource-variable/plus-jakarta-sans`, imported in `app/App.tsx`), with Noto Sans Bengali
and system fonts as fallbacks for Bangla.

### Tokens (Tailwind classes, values in `src/index.css`)

| Class family | Use |
| --- | --- |
| `bg-canvas` | Page background (warm light gray / warm near-black). |
| `bg-surface`, `bg-raised`, `bg-sunken` | Cards; menus and modals; inner trays, inputs at rest, table header hover. |
| `border-line`, `border-line-strong` | Hairlines only. Prefer `ring-1 ring-line/70` on cards. |
| `text-fg`, `text-muted`, `text-subtle` | Body text; secondary text (AA everywhere); hints inside white cards only. |
| `bg-brand` / `text-brand` / `bg-brand-hover` / `text-brand-fg` | Vivid orange #F2610D: primary buttons, bars, sparklines, dots, active-nav marker, focus ring. Not for small text. |
| `text-accent`, `bg-accent-soft`, `bg-accent-tint` | Deeper orange #C2410C for orange TEXT and icons (links, chips), AA on white and on `accent-soft`. |
| `bg-ink`, `text-ink-fg` | Near-black dark buttons and tooltips (inverts in dark mode). |
| `qf-feature` (CSS class), `text-feature-fg`, `text-feature-muted` | The deep-brown feature card. |
| `bg-chart-1` .. `bg-chart-4` | Chart palette: orange, beige, brown, peach. In SVG/recharts use `useChartColors()`. |
| `success`, `warning`, `danger`, `info` (+ `-soft`) | Status colors. |
| Radii | `rounded-md` 10px (small controls), `rounded-lg` 14px, `rounded-xl` 18px (inputs, inner panels), `rounded-2xl` 22px (cards), `rounded-full` (buttons, pills, nav items). |
| Shadows | `shadow-card` (cards), `shadow-soft` (pills, small floating things), `shadow-pop` (menus, modals). |
| CSS helpers | `.qf-card` (white card), `.qf-feature`, `.qf-field`, `.qf-link`, `.qf-kbd`. |

### Layout rules

- Page: `<Page>` then `<PageHeader title description actions>`. One-line description that says what the page is for.
- Button order: secondary (outline) buttons first, the single primary orange action last (rightmost).
- Group content in `SectionCard`s. A `SectionCard tone="muted"` is a gray tray that holds white `StatCard`s.
- Use `Skeleton` / `SkeletonRows` (shaped loading) rather than a spinner where content has a known shape.
- Every empty state gets an `EmptyState` with a clear next-step button.
- Must not overflow horizontally at 1024 px wide with the sidebar open (the content area is then 772 px).

### Copy rules (no technology talk)

The UI never mentions or visually signals AI: no "AI", "LLM", "model", vendor names, "prompt" (say "question"),
"tokens", "temperature", "generated by", and no sparkle / wand / robot / brain icons. Prefer plain, task-focused words:
"Suggested query (you can edit it)", "Explain this query", "Plain-English explanation", "Try again", "How sure we
are: High / Medium / Low". Internal identifiers, API fields and routes keep their names. `describeError()`,
`ErrorBanner`, `ErrorState` and `toast.error` already rewrite server messages with `plainLanguage()`; call
`plainLanguage(text)` yourself before showing any other server-provided free text.

### Building blocks

| Component | Props |
| --- | --- |
| `PageHeader` | `title: ReactNode`, `description?`, `actions?`, `eyebrow?`, `className?` |
| `SectionCard` | `title?`, `subtitle?`, `actions?` (right side), `icon?` (small circle), `tone?: "default" \| "muted"`, `className?`, `bodyClassName?`, `ariaLabel?`, `children` |
| `Card` | unchanged API (`title`, `description`, `actions`, `className`, `bodyClassName`); now a white 22px card without a header divider |
| `StatCard` | `icon?`, `label`, `value: ReactNode`, `trend?: number \| null` (percent; null hides), `trendSuffix?`, `trendGoodWhen?: "up" \| "down"`, `hint?`, `sparkline?: number[]`, `sparklineLabel?`, `variant?: "default" \| "feature"`, `loading?`, `footer?`, `className?` |
| `TrendChip` | `value: number \| null`, `suffix?`, `goodWhen?`, `tone?: "default" \| "light"`; helper `percentChange(current, previous)` returns null without a baseline |
| `Sparkline` | `values: number[]`, `height?` (56), `tone?: "brand" \| "light"`, `ariaLabel?` (omit = decorative), `className?` |
| `MiniBarChart` | `data: { label, value, secondary?, title? }[]`, `height?` (160), `valueLabel?`, `secondaryLabel?`, `ariaLabel` (required; renders an sr-only table), `highlightIndex?`, `className?`. Orange `value` stacked under beige `secondary`, pill bars. |
| `StatusPill` | `status?: string` (any API status word) or `tone` + `children`; `className?`, `title?`. Roomy "● Completed" pill for tables. `StatusBadge` is the compact version; `statusTone(s)` / `statusLabel(s)` expose the mapping. |
| `Badge` | adds `dot?: boolean`, `size?: "sm" \| "md"`, tone `"dark"` |
| `Avatar` | `name` (name or email), `size?: "xs" \| "sm" \| "md" \| "lg"`, `accent?` (orange, for "you"), `label?` (omit when the name is printed next to it), `className?`; helper `initialsOf(name)` |
| `SegmentedControl<T>` | `options: { value: T, label, icon?, disabled?, ariaLabel? }[]`, `value: T`, `onChange(value: T)`, `label` (required, radiogroup name), `size?: "sm" \| "md"`, `className?`. Pass `T` explicitly when TS widens it: `<SegmentedControl<"a" \| "b"> …/>` |
| `Tabs` | unchanged API; now rendered as a pill segmented tab list |
| `KeyHint` | `keys: string[]` (`"Mod"` = Ctrl or Cmd), `className?`; helper `isMacLike()` |
| `useChartColors()` | resolved `{ primary, secondary, tertiary, quaternary, series[], axis, grid, fg, surface, line }` for SVG / recharts |
| `Button` | variants `primary` (orange), `dark`, `secondary` = `outline` (white pill), `ghost`, `danger`; sizes `sm` 32px, `md` 40px, `lg` 48px; `icon`, `iconRight`, `loading` |
| `IconButton` | `label` (required), `variant?: "ghost" \| "circle" \| "dark" \| "primary"`, `size?: "sm" \| "md" \| "lg"`, `active?` |
| `Dropdown` | unchanged API; default trigger is a white pill. For a "This week ⌄" selector pass the label + a `ChevronDown` as `trigger` and `selected` on items. |

Shell: the sidebar groups and labels live in `src/app/navigation.tsx` (`NAV_GROUPS`, also used by the Ctrl/Cmd+K search
palette in `src/app/CommandPalette.tsx`, which searches pages, the active database's tables, and can open a
question in Ask). Home reads `GET /overview` (docs/API.md 3.15) through `src/features/home/overview.ts`, query key
`["overview", workspaceId, days]`.
## Component gallery

`npm run dev`, sign in, open `/dev/components`. It exercises every shared component against the active connection
and is the quickest way to see intended usage.
