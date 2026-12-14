import { createContext, type ReactNode, useContext, useMemo } from "react"

import type { StatusCategory, StatusInfo } from "@/api"
import {
  categoryOf,
  FALLBACK_STATUSES,
  isActionable,
  isDone,
  statusBuckets,
  statusColor,
  statusList,
  statusRank,
  withObservedStatuses,
} from "@/lib/status"
import { useIssues, useStatuses } from "@/queries"

export interface StatusMeta {
  statuses: StatusInfo[]
  buckets: string[]
  categoryOf: (status: string) => StatusCategory
  isDone: (status: string) => boolean
  isActionable: (status: string) => boolean
  rank: (status: string) => number | undefined
  color: (status: string) => string
}

function metaFor(statuses: StatusInfo[]): StatusMeta {
  return {
    statuses,
    buckets: statusBuckets(statuses),
    categoryOf: (status) => categoryOf(status, statuses),
    isDone: (status) => isDone(status, statuses),
    isActionable: (status) => isActionable(status, statuses),
    rank: (status) => statusRank(status, statuses),
    color: (status) => statusColor(status, categoryOf(status, statuses)),
  }
}

// The fallback meta keeps every route usable while /api/statuses is loading or
// unavailable; bd replaces it as soon as the query resolves.
const FALLBACK_META = metaFor(FALLBACK_STATUSES)
const StatusMetaContext = createContext<StatusMeta>(FALLBACK_META)

export function StatusMetaProvider({ children }: { children: ReactNode }) {
  const { data } = useStatuses()
  const { data: issues } = useIssues()

  // Keyed on the distinct status names so a routine issue refetch keeps the
  // same meta object and does not invalidate every consumer's memos.
  const observed = useMemo(
    () =>
      [...new Set((issues ?? []).map((i) => i.status))].toSorted().join("\n"),
    [issues],
  )

  const meta = useMemo(
    () =>
      metaFor(
        withObservedStatuses(
          statusList(data),
          observed ? observed.split("\n") : [],
        ),
      ),
    [data, observed],
  )

  return (
    <StatusMetaContext.Provider value={meta}>
      {children}
    </StatusMetaContext.Provider>
  )
}

export function useStatusMeta(): StatusMeta {
  return useContext(StatusMetaContext)
}
