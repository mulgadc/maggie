import { X } from "lucide-react"
import { useMemo } from "react"

import { StatusDot } from "@/components/badges"
import { useStatusMeta } from "@/components/status-meta"
import {
  applyFilters,
  emptyFilters,
  facetLabels,
  facetStatusChips,
  type Filters,
  type GroupMode,
  type StatusBucket,
  toGroupMode,
  uniqueSorted,
} from "@/lib/filter"
import { statusLabel } from "@/lib/status"
import { useIssues } from "@/queries"

const FIELD =
  "rounded-md border border-line bg-bg px-2 py-1 text-sm text-text focus:border-accent focus:outline-none"

function StatusChips({
  chips,
  active,
  onChange,
}: {
  chips: string[]
  active: StatusBucket[]
  onChange: (next: StatusBucket[]) => void
}) {
  const toggle = (s: StatusBucket) => {
    onChange(
      active.includes(s) ? active.filter((x) => x !== s) : [...active, s],
    )
  }

  return (
    <div className="flex flex-wrap items-center gap-1">
      {chips.map((s) => {
        const on = active.includes(s)

        return (
          <button
            key={s}
            type="button"
            aria-pressed={on}
            onClick={() => {
              toggle(s)
            }}
            className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs whitespace-nowrap ${
              on
                ? "border-line text-text"
                : "border-transparent text-muted line-through opacity-50"
            }`}
            title={on ? `hide ${statusLabel(s)}` : `show ${statusLabel(s)}`}
          >
            <StatusDot status={s} />
            {statusLabel(s)}
          </button>
        )
      })}
    </div>
  )
}

export function FilterBar({
  filters,
  onChange,
  groupMode,
  onGroupMode,
}: {
  filters: Filters
  onChange: (f: Filters) => void
  groupMode?: GroupMode
  onGroupMode?: (m: GroupMode) => void
}) {
  const { data: issues } = useIssues()
  const { buckets, isDone } = useStatusMeta()
  // Memoised so the derived lists below keep a stable dependency.
  const all = useMemo(() => issues ?? [], [issues])

  const types = useMemo(() => uniqueSorted(all.map((i) => i.issue_type)), [all])

  const assignees = useMemo(
    () => uniqueSorted(all.map((i) => i.assignee)),
    [all],
  )

  const owners = useMemo(() => uniqueSorted(all.map((i) => i.owner)), [all])

  const labels = useMemo(
    () => facetLabels(all, filters, isDone),
    [all, filters, isDone],
  )

  const matched = useMemo(
    () => applyFilters(all, filters, isDone).length,
    [all, filters, isDone],
  )

  const chips = useMemo(
    () => facetStatusChips(all, filters, buckets, isDone),
    [all, buckets, filters, isDone],
  )

  const set = (patch: Partial<Filters>) => {
    onChange({ ...filters, ...patch })
  }

  const reset = emptyFilters(buckets)
  const dirty = JSON.stringify(filters) !== JSON.stringify(reset)

  return (
    <div className="flex flex-col gap-2 border-b border-line bg-bg px-5 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <input
          className={`${FIELD} w-64`}
          placeholder="search e.g. maggie-*"
          value={filters.idGlob || filters.text}
          onChange={(e) => {
            const v = e.target.value
            // `*` switches the box into id-glob mode; otherwise free substring.
            set(
              v.includes("*")
                ? { idGlob: v, text: "" }
                : { text: v, idGlob: "" },
            )
          }}
        />
        <select
          className={FIELD}
          value={String(filters.priority)}
          onChange={(e) => {
            set({
              priority:
                e.target.value === "all" ? "all" : Number(e.target.value),
            })
          }}
        >
          <option value="all">priority: all</option>
          {[0, 1, 2, 3, 4].map((p) => (
            <option key={p} value={p}>
              P{p}
            </option>
          ))}
        </select>
        <select
          className={FIELD}
          value={filters.type}
          onChange={(e) => {
            set({ type: e.target.value })
          }}
        >
          <option value="all">type: all</option>
          {types.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        <select
          className={`${FIELD} max-w-48`}
          value={filters.assignee}
          onChange={(e) => {
            set({ assignee: e.target.value })
          }}
        >
          <option value="all">assignee: all</option>
          {assignees.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </select>
        <select
          className={`${FIELD} max-w-48`}
          value={filters.owner}
          onChange={(e) => {
            set({ owner: e.target.value })
          }}
        >
          <option value="all">owner: all</option>
          {owners.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
        <select
          className={`${FIELD} max-w-48`}
          value={filters.label}
          onChange={(e) => {
            set({ label: e.target.value })
          }}
        >
          <option value="all">label: all</option>
          {labels.map((l) => (
            <option key={l} value={l}>
              {l}
            </option>
          ))}
        </select>
        {dirty ? (
          <button
            type="button"
            onClick={() => {
              onChange(reset)
            }}
            className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 text-sm text-muted hover:text-text"
          >
            <X size={14} /> clear
          </button>
        ) : null}
        {onGroupMode ? (
          <select
            className={`${FIELD} ml-auto`}
            value={groupMode ?? "none"}
            onChange={(e) => {
              onGroupMode(toGroupMode(e.target.value) ?? "none")
            }}
          >
            <option value="none">group: none</option>
            <option value="epic">group: epic</option>
            <option value="label">group: label</option>
          </select>
        ) : null}
        <span className={`text-sm text-muted ${onGroupMode ? "" : "ml-auto"}`}>
          {matched} of {all.length}
        </span>
      </div>
      <StatusChips
        chips={chips}
        active={filters.statuses}
        onChange={(statuses) => {
          set({ statuses })
        }}
      />
    </div>
  )
}
