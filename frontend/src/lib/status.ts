import type {
  Status,
  StatusCategory,
  StatusInfo,
  StatusesResponse,
} from "@/api"

export const CORE_STATUSES: Status[] = [
  "open",
  "in_progress",
  "blocked",
  "deferred",
  "closed",
]

// FALLBACK_STATUSES mirrors the original built-in set so the UI renders before
// (or without) /api/statuses. bd remains the source of truth once it responds.
export const FALLBACK_STATUSES: StatusInfo[] = [
  { name: "open", category: "active" },
  { name: "in_progress", category: "wip" },
  { name: "blocked", category: "wip" },
  { name: "deferred", category: "frozen" },
  { name: "closed", category: "done" },
]

// statusList flattens bd's built-in and custom statuses, falling back to the
// built-ins when the endpoint has not answered yet.
export function statusList(response?: StatusesResponse): StatusInfo[] {
  const builtIn = response?.built_in_statuses ?? []

  if (!builtIn.length) {
    return [...FALLBACK_STATUSES]
  }

  const seen = new Set<string>()
  const out: StatusInfo[] = []

  for (const s of [...builtIn, ...(response?.custom_statuses ?? [])]) {
    if (!seen.has(s.name)) {
      seen.add(s.name)
      out.push(s)
    }
  }

  return out
}

// withObservedStatuses appends statuses seen on issues but missing from the
// bd list (stale cache, failed endpoint) as "unspecified", so no issue is
// filtered out or left without a board column.
export function withObservedStatuses(
  list: StatusInfo[],
  observed: Iterable<string>,
): StatusInfo[] {
  const known = new Set(list.map((s) => s.name))

  const extra = [...new Set(observed)]
    .filter((name) => name !== "" && !known.has(name))
    .toSorted()

  return [
    ...list,
    ...extra.map((name): StatusInfo => ({ name, category: "unspecified" })),
  ]
}

// statusBuckets is the full filter universe: the five core statuses, the
// "finding" pseudo-status, then every other bd status in bd order.
export function statusBuckets(list: StatusInfo[]): string[] {
  const out = new Set<string>([...CORE_STATUSES, "finding"])

  for (const s of list) {
    if (!out.has(s.name)) {
      out.add(s.name)
    }
  }

  return [...out]
}

export function categoryOf(status: string, list: StatusInfo[]): StatusCategory {
  return list.find((s) => s.name === status)?.category ?? "unspecified"
}

// isDone treats the done category as closed. The name check keeps a bare
// "closed" done even if the status list is stale or missing it.
export function isDone(status: string, list: StatusInfo[]): boolean {
  return status === "closed" || categoryOf(status, list) === "done"
}

export function isActionable(status: string, list: StatusInfo[]): boolean {
  const category = categoryOf(status, list)

  return category === "active" || category === "wip"
}

// statusRank orders actionable work: in-flight (wip) before ready (active),
// with blocked last. Non-actionable statuses have no rank.
export function statusRank(
  status: string,
  list: StatusInfo[],
): number | undefined {
  if (status === "blocked") {
    return 2
  }

  const category = categoryOf(status, list)

  if (category === "wip") {
    return 0
  }

  if (category === "active") {
    return 1
  }

  return undefined
}

export function statusLabel(status: string): string {
  return status.replaceAll("_", " ")
}

// labelHue maps a name to a stable hue so each label (and unnamed status)
// keeps one colour everywhere.
export function labelHue(label: string): number {
  let h = 0

  for (let i = 0; i < label.length; i++) {
    h = (h * 31 + (label.codePointAt(i) ?? 0)) % 360
  }

  return h
}

// Known statuses keep the palette the UI has always used; the CSS variables
// follow the dark theme.
function knownColor(status: string): string | undefined {
  switch (status) {
    case "open": {
      return "var(--color-st-open)"
    }

    case "in_progress": {
      return "var(--color-st-in_progress)"
    }

    case "blocked": {
      return "var(--color-st-blocked)"
    }

    case "deferred": {
      return "var(--color-st-deferred)"
    }

    case "closed": {
      return "var(--color-st-closed)"
    }

    case "pinned": {
      return "var(--color-st-pinned)"
    }

    case "hooked": {
      return "var(--color-st-hooked)"
    }

    case "finding": {
      return "var(--color-st-finding)"
    }

    default: {
      return undefined
    }
  }
}

// Category hues sit on the matching built-in colour so a custom status still
// reads as active/wip/frozen/done at a glance. The comments name the token each
// hue comes from.
const CATEGORY_HSL: Partial<
  Record<StatusCategory, { h: number; s: number; l: number }>
> = {
  // --color-st-open
  active: { h: 199, s: 94, l: 60 },
  // --color-st-in_progress
  wip: { h: 41, s: 87, l: 55 },
  // --color-st-deferred
  frozen: { h: 258, s: 92, l: 76 },
  // --color-st-closed
  done: { h: 215, s: 13, l: 41 },
}

// statusColor returns a CSS colour for a status. Built-ins use their exact
// token; custom statuses take the category colour with a noticeable
// deterministic hue offset, and an unknown category falls back to a stable
// hash.
export function statusColor(status: string, category: StatusCategory): string {
  const known = knownColor(status)

  if (known) {
    return known
  }

  const base = CATEGORY_HSL[category]

  if (!base) {
    return `hsl(${labelHue(status)} 70% 72%)`
  }

  const hue = labelHue(status)
  const spread = 20 + (hue % 26)
  const jitter = hue % 2 === 0 ? spread : -spread
  const shifted = (base.h + jitter + 360) % 360

  return `hsl(${shifted} ${base.s}% ${base.l}%)`
}
