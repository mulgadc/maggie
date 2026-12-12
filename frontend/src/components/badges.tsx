import type { CSSProperties } from "react"

import type { Status } from "@/api"
import { useStatusMeta } from "@/components/status-meta"
import type { StatusBucket } from "@/lib/filter"
import { labelHue, statusLabel } from "@/lib/status"

// Indexed by priority; anything outside P0-P4 falls back to the last entry.
const PRIORITY_STYLE = [
  "text-pr-0 bg-pr-0/12 ring-pr-0/25",
  "text-pr-1 bg-pr-1/12 ring-pr-1/25",
  "text-pr-2 bg-pr-2/12 ring-pr-2/25",
  "text-pr-3 bg-pr-3/12 ring-pr-3/25",
  "text-pr-4 bg-pr-4/12 ring-pr-4/25",
] as const

const PILL =
  "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 font-medium text-xs ring-1 ring-inset"

// Status colours are derived at runtime, so the tint has to be inline: a
// Tailwind class name cannot carry a dynamic colour. color-mix in oklab keeps
// the old Tailwind output's 12% background / 25% ring recipe.
function tint(color: string): CSSProperties {
  return {
    color,
    backgroundColor: `color-mix(in oklab, ${color} 12%, transparent)`,
    ["--tw-ring-color" as string]: `color-mix(in oklab, ${color} 25%, transparent)`,
  }
}

export function StatusBadge({ status }: { status: Status }) {
  const { color } = useStatusMeta()
  const c = color(status)

  return (
    <span className={PILL} style={tint(c)}>
      <span className="size-1.5 rounded-full" style={{ backgroundColor: c }} />
      {statusLabel(status)}
    </span>
  )
}

export function PriorityBadge({ priority }: { priority: number }) {
  const style = PRIORITY_STYLE[priority] ?? PRIORITY_STYLE[4]

  return <span className={`${PILL} ${style}`}>P{priority}</span>
}

export function TypeBadge({ type }: { type: string }) {
  const style =
    type === "epic"
      ? "bg-accent/15 text-accent ring-accent/30"
      : "bg-surface2 text-muted ring-line"

  return <span className={`${PILL} ${style}`}>{type}</span>
}

// labelHue maps a label to a stable hue so each tag keeps one colour everywhere.
export function LabelChip({ label }: { label: string }) {
  const h = labelHue(label)

  return (
    <span
      className={`${PILL} ring-1 ring-inset`}
      style={{
        color: `hsl(${h} 70% 72%)`,
        backgroundColor: `hsl(${h} 70% 72% / 0.12)`,
        // The hue is derived per label, so the ring colour cannot be a class.
        ["--tw-ring-color" as string]: `hsl(${h} 70% 72% / 0.3)`,
      }}
    >
      {label}
    </span>
  )
}

export function StatusDot({ status }: { status: StatusBucket }) {
  const { color } = useStatusMeta()

  return (
    <span
      className="inline-block size-2 shrink-0 rounded-full"
      style={{ backgroundColor: color(status) }}
      title={status}
    />
  )
}
