import type { StatusCategory, StatusesResponse } from "@/api"
import {
  CORE_STATUSES,
  FALLBACK_STATUSES,
  categoryOf,
  isActionable,
  isDone,
  labelHue,
  statusBuckets,
  statusColor,
  statusLabel,
  statusList,
  statusRank,
  withObservedStatuses,
} from "@/lib/status"

const RESPONSE: StatusesResponse = {
  schema_version: 1,
  built_in_statuses: [
    { name: "open", category: "active" },
    { name: "in_progress", category: "wip" },
    { name: "blocked", category: "wip" },
    { name: "deferred", category: "frozen" },
    { name: "closed", category: "done" },
    { name: "pinned", category: "frozen" },
    { name: "hooked", category: "wip" },
  ],
  custom_statuses: [
    { name: "review", category: "active" },
    { name: "test", category: "wip" },
  ],
}

const LIST = statusList(RESPONSE)

// Simulates an external /api/statuses payload carrying a category outside the
// contract; TypeScript only allows the cast behind this one guarded constant.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- malformed external payload
const UNKNOWN_CATEGORY = "bogus" as StatusCategory

describe("statusList", () => {
  it("falls back to the original five statuses before the endpoint answers", () => {
    expect(statusList()).toEqual(FALLBACK_STATUSES)
    expect(statusList({ built_in_statuses: [] })).toEqual(FALLBACK_STATUSES)
    expect(FALLBACK_STATUSES.map((s) => s.name)).toEqual([...CORE_STATUSES])
  })

  it("keeps bd's built-ins and appends custom statuses", () => {
    expect(LIST.map((s) => s.name)).toEqual([
      "open",
      "in_progress",
      "blocked",
      "deferred",
      "closed",
      "pinned",
      "hooked",
      "review",
      "test",
    ])
    expect(LIST.at(-2)).toEqual({ name: "review", category: "active" })
  })

  it("dedupes a custom status that shadows a built-in name", () => {
    const list = statusList({
      built_in_statuses: [{ name: "open", category: "active" }],
      custom_statuses: [{ name: "open", category: "wip" }],
    })

    expect(list).toEqual([{ name: "open", category: "active" }])
  })
})

describe("withObservedStatuses", () => {
  it("appends statuses missing from the bd list as unspecified, sorted", () => {
    const list = withObservedStatuses(FALLBACK_STATUSES, [
      "review",
      "open",
      "hooked",
      "review",
    ])

    expect(list.slice(0, FALLBACK_STATUSES.length)).toEqual(FALLBACK_STATUSES)
    expect(list.slice(FALLBACK_STATUSES.length)).toEqual([
      { name: "hooked", category: "unspecified" },
      { name: "review", category: "unspecified" },
    ])
  })

  it("keeps bd's category for a status bd already reports", () => {
    expect(withObservedStatuses(LIST, ["review", "test"])).toEqual(LIST)
  })

  it("ignores an empty status", () => {
    expect(withObservedStatuses(FALLBACK_STATUSES, [""])).toEqual(
      FALLBACK_STATUSES,
    )
  })

  it("makes an observed status a filter bucket that is neither done nor actionable", () => {
    const list = withObservedStatuses(FALLBACK_STATUSES, ["review"])

    expect(statusBuckets(list)).toContain("review")
    expect(isDone("review", list)).toBe(false)
    expect(isActionable("review", list)).toBe(false)
    expect(statusRank("review", list)).toBeUndefined()
  })
})

describe("statusBuckets", () => {
  it("puts the core statuses first, then finding, then other bd statuses", () => {
    expect(statusBuckets(LIST)).toEqual([
      "open",
      "in_progress",
      "blocked",
      "deferred",
      "closed",
      "finding",
      "pinned",
      "hooked",
      "review",
      "test",
    ])
  })

  it("does not duplicate a custom status named finding", () => {
    const list = statusList({
      built_in_statuses: [{ name: "open", category: "active" }],
      custom_statuses: [{ name: "finding", category: "active" }],
    })

    expect(statusBuckets(list)).toEqual([...CORE_STATUSES, "finding"])
  })
})

describe("categoryOf", () => {
  it("reads the category from the status list", () => {
    expect(categoryOf("open", LIST)).toBe("active")
    expect(categoryOf("test", LIST)).toBe("wip")
    expect(categoryOf("closed", LIST)).toBe("done")
  })

  it("returns unspecified for an unknown status", () => {
    expect(categoryOf("gone", LIST)).toBe("unspecified")
  })
})

describe("isDone", () => {
  it("treats the done category and the closed fallback as finished", () => {
    expect(isDone("closed", LIST)).toBe(true)
    expect(isDone("closed", [])).toBe(true)
    expect(isDone("archived", [{ name: "archived", category: "done" }])).toBe(
      true,
    )
  })

  it("leaves actionable and frozen statuses open", () => {
    expect(isDone("review", LIST)).toBe(false)
    expect(isDone("deferred", LIST)).toBe(false)
    expect(isDone("gone", LIST)).toBe(false)
  })
})

describe("isActionable", () => {
  it("includes active and wip statuses", () => {
    expect(isActionable("open", LIST)).toBe(true)
    expect(isActionable("review", LIST)).toBe(true)
    expect(isActionable("in_progress", LIST)).toBe(true)
    expect(isActionable("test", LIST)).toBe(true)
    expect(isActionable("blocked", LIST)).toBe(true)
  })

  it("excludes frozen, done and unknown statuses", () => {
    expect(isActionable("deferred", LIST)).toBe(false)
    expect(isActionable("pinned", LIST)).toBe(false)
    expect(isActionable("closed", LIST)).toBe(false)
    expect(isActionable("gone", LIST)).toBe(false)
  })
})

describe("statusRank", () => {
  it("puts wip first, active second and blocked last", () => {
    expect(statusRank("in_progress", LIST)).toBe(0)
    expect(statusRank("test", LIST)).toBe(0)
    expect(statusRank("hooked", LIST)).toBe(0)
    expect(statusRank("open", LIST)).toBe(1)
    expect(statusRank("review", LIST)).toBe(1)
    expect(statusRank("blocked", LIST)).toBe(2)
  })

  it("leaves non-actionable statuses unranked", () => {
    expect(statusRank("deferred", LIST)).toBeUndefined()
    expect(statusRank("closed", LIST)).toBeUndefined()
    expect(statusRank("gone", LIST)).toBeUndefined()
  })
})

describe("statusLabel", () => {
  it("turns every underscore into a space", () => {
    expect(statusLabel("in_progress")).toBe("in progress")
    expect(statusLabel("a_b_c")).toBe("a b c")
    expect(statusLabel("review")).toBe("review")
  })
})

describe("statusColor", () => {
  it("keeps the exact token for every known status", () => {
    expect(statusColor("open", "active")).toBe("var(--color-st-open)")
    expect(statusColor("in_progress", "wip")).toBe(
      "var(--color-st-in_progress)",
    )
    expect(statusColor("blocked", "wip")).toBe("var(--color-st-blocked)")
    expect(statusColor("deferred", "frozen")).toBe("var(--color-st-deferred)")
    expect(statusColor("closed", "done")).toBe("var(--color-st-closed)")
    expect(statusColor("pinned", "frozen")).toBe("var(--color-st-pinned)")
    expect(statusColor("hooked", "wip")).toBe("var(--color-st-hooked)")
    expect(statusColor("finding", "unspecified")).toBe(
      "var(--color-st-finding)",
    )
  })

  it("derives a deterministic category colour for a custom status", () => {
    const active = statusColor("review", "active")

    expect(active).toBe("hsl(235 94% 60%)")
    expect(statusColor("review", "active")).toBe(active)
    expect(statusColor("test", "wip")).toBe("hsl(67 87% 55%)")
  })

  it("offsets custom statuses within a category by name", () => {
    expect(statusColor("review", "active")).not.toBe(
      statusColor("triage", "active"),
    )
  })

  it("hashes an unspecified status onto a stable hue", () => {
    expect(statusColor("mystery", "unspecified")).toBe("hsl(287 70% 72%)")
    expect(statusColor("mystery", "unspecified")).toBe(
      statusColor("mystery", "unspecified"),
    )
  })

  it("falls back to the hash when the category is unknown at runtime", () => {
    expect(statusColor("open", UNKNOWN_CATEGORY)).toBe("var(--color-st-open)")
    expect(statusColor("review", UNKNOWN_CATEGORY)).toBe(
      `hsl(${labelHue("review")} 70% 72%)`,
    )
  })
})

describe("labelHue", () => {
  it("is stable and within the hue circle", () => {
    expect(labelHue("ui")).toBe(labelHue("ui"))
    expect(labelHue("ui")).toBeGreaterThanOrEqual(0)
    expect(labelHue("ui")).toBeLessThan(360)
  })
})
