import { createFileRoute, useNavigate } from "@tanstack/react-router"
import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type Simulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from "d3-force"
import { select } from "d3-selection"
import {
  type D3ZoomEvent,
  zoom,
  type ZoomTransform,
  zoomIdentity,
} from "d3-zoom"
import { useEffect, useMemo, useRef, useState } from "react"

import type { Issue, Status } from "@/api"
import { useStatusMeta } from "@/components/status-meta"
import { applyFilters, paramsToFilters } from "@/lib/filter"
import { CORE_STATUSES, labelHue, statusLabel } from "@/lib/status"
import { useGraph, useIssues } from "@/queries"

const CORE_STATUS_SET = new Set<string>(CORE_STATUSES)

interface Node extends SimulationNodeDatum {
  id: string
  title: string
  status: Status
  // primary label, drives cluster placement
  label?: string
}

interface Link extends SimulationLinkDatum<Node> {
  key: string
  // endpoint ids; d3-force rewrites source/target to node objects in place
  from: string
  to: string
  dashed: boolean
}

export const Route = createFileRoute("/graph")({
  component: Graph,
})

function Graph() {
  const navigate = useNavigate()
  const search = Route.useSearch()
  const { data: issues, isLoading: li } = useIssues()
  const { data: edges, isLoading: le, error } = useGraph()
  const { buckets, isDone } = useStatusMeta()

  // Apply the shared filter bar so the graph honours the same status/label/etc
  // filters as the table and board. The result has to be referentially stable:
  // a fresh node array each render restarts the simulation before it can tick.
  const filters = useMemo(
    () => paramsToFilters(search, buckets),
    [search, buckets],
  )

  const filtered = useMemo(
    () => applyFilters(issues ?? [], filters, isDone),
    [issues, filters, isDone],
  )

  const hasLabels = useMemo(
    () => filtered.some((i) => (i.labels ?? []).length > 0),
    [filtered],
  )

  const [pref, setPref] = useState<boolean | null>(null)
  const clustered = pref ?? hasLabels

  // Default graph shows only beads that carry an edge. Cluster mode instead
  // shows every labelled bead grouped into its label's bubble, so beads that
  // share a feature clump together even without a direct dependency. Both modes
  // are restricted to beads that pass the active filters.
  const { nodes, links } = useMemo(() => {
    const byId = new Map<string, Issue>(filtered.map((i) => [i.id, i]))
    let graphNodes: Node[]

    if (clustered) {
      graphNodes = filtered
        .filter((i) => (i.labels ?? []).length > 0)
        .map((i) => ({
          id: i.id,
          title: i.title,
          status: i.status,
          label: i.labels?.[0],
        }))
    } else {
      const ids = new Set<string>()

      for (const e of edges ?? []) {
        if (byId.has(e.from) && byId.has(e.to)) {
          ids.add(e.from)
          ids.add(e.to)
        }
      }

      graphNodes = [...ids].map((id) => {
        const i = byId.get(id)

        return { id, title: i?.title ?? id, status: i?.status ?? "open" }
      })
    }

    const present = new Set(graphNodes.map((n) => n.id))

    const graphLinks: Link[] = (edges ?? [])
      .filter((e) => present.has(e.from) && present.has(e.to))
      .map((e) => ({
        key: `${e.from}->${e.to}`,
        from: e.from,
        to: e.to,
        source: e.from,
        target: e.to,
        dashed: e.dashed,
      }))

    return { nodes: graphNodes, links: graphLinks }
  }, [filtered, edges, clustered])

  if (li || le) {
    return <p className="text-muted">loading…</p>
  }

  if (error) {
    return <p className="text-st-blocked">error: {error.message}</p>
  }

  if (nodes.length === 0) {
    return (
      <p className="text-muted">
        {clustered
          ? "no labelled beads to cluster"
          : "no dependencies to graph"}
      </p>
    )
  }

  return (
    <ForceGraph
      nodes={nodes}
      links={links}
      clustered={clustered}
      canCluster={hasLabels}
      onToggleCluster={() => {
        setPref(!clustered)
      }}
      onSelect={async (id) => {
        await navigate({ to: ".", search: (s) => ({ ...s, issue: id }) })
      }}
    />
  )
}

interface Bubble {
  label: string
  cx: number
  cy: number
  r: number
}

interface Pos {
  x: number
  y: number
}

type PosMap = Map<string, Pos>

function snapshot(nodes: Node[]): PosMap {
  return new Map(nodes.map((n) => [n.id, { x: n.x ?? 0, y: n.y ?? 0 }]))
}

// posOf reads a node's drawn position, falling back to whatever the simulation
// has already written for the ticks before the first snapshot lands.
function posOf(pos: PosMap, n: Node): Pos {
  return pos.get(n.id) ?? { x: n.x ?? 0, y: n.y ?? 0 }
}

function ForceGraph({
  nodes,
  links,
  clustered,
  canCluster,
  onToggleCluster,
  onSelect,
}: {
  nodes: Node[]
  links: Link[]
  clustered: boolean
  canCluster: boolean
  onToggleCluster: () => void
  onSelect: (id: string) => void
}) {
  const svgRef = useRef<SVGSVGElement>(null)
  const simRef = useRef<Simulation<Node, Link>>(null)
  const { color } = useStatusMeta()
  // d3 mutates node.x/node.y in place, which no renderer can observe. Each tick
  // snapshots them into state so the positions the graph draws are a value.
  const [pos, setPos] = useState<PosMap>(new Map())
  const [tf, setTf] = useState<ZoomTransform>(zoomIdentity)
  const [size, setSize] = useState({ w: 800, h: 600 })
  const nodeById = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes])

  // Distinct primary labels become the cluster anchors, laid out on a ring.
  const clusterLabels = useMemo(
    () =>
      [
        ...new Set(nodes.map((n) => n.label).filter((l): l is string => !!l)),
      ].toSorted(),
    [nodes],
  )

  const centers = useMemo(() => {
    const m = new Map<string, { x: number; y: number }>()
    const cx = size.w / 2
    const cy = size.h / 2
    const r = Math.min(size.w, size.h) * 0.34

    for (const [i, l] of clusterLabels.entries()) {
      if (clusterLabels.length === 1) {
        m.set(l, { x: cx, y: cy })
        continue
      }

      const a = (i / clusterLabels.length) * 2 * Math.PI - Math.PI / 2
      m.set(l, { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) })
    }

    return m
  }, [clusterLabels, size.w, size.h])

  useEffect(() => {
    const el = svgRef.current

    const ro = new ResizeObserver(([entry]) => {
      if (!entry) {
        return
      }

      const { width, height } = entry.contentRect
      setSize({ w: width, h: height })
    })

    if (el) {
      ro.observe(el)
    }

    return () => {
      ro.disconnect()
    }
  }, [])

  useEffect(() => {
    const sim = forceSimulation(nodes)
      .force(
        "link",
        forceLink<Node, Link>(links)
          .id((d) => d.id)
          .distance(clustered ? 55 : 90),
      )
      .force("charge", forceManyBody().strength(clustered ? -140 : -320))
      .force("collide", forceCollide(clustered ? 20 : 28))

    if (clustered) {
      const at = (n: Node, k: "x" | "y") => {
        const c = centers.get(n.label ?? "")

        return k === "x" ? (c?.x ?? size.w / 2) : (c?.y ?? size.h / 2)
      }

      sim
        .force("x", forceX<Node>((n) => at(n, "x")).strength(0.25))
        .force("y", forceY<Node>((n) => at(n, "y")).strength(0.25))
    } else {
      sim.force("center", forceCenter(size.w / 2, size.h / 2))
    }

    sim.on("tick", () => {
      setPos(snapshot(nodes))
    })
    simRef.current = sim

    return () => {
      sim.stop()
    }
  }, [nodes, links, size.w, size.h, clustered, centers])

  useEffect(() => {
    const el = svgRef.current

    if (el) {
      const z = zoom<SVGSVGElement, unknown>()
        .scaleExtent([0.2, 4])
        .on("zoom", (e: D3ZoomEvent<SVGSVGElement, unknown>) => {
          setTf(e.transform)
        })

      select(el).call(z)
    }

    return () => {
      if (el) {
        select(el).on(".zoom", null)
      }
    }
  }, [])

  const drag = (n: Node) => (e: React.PointerEvent) => {
    e.stopPropagation()
    const sim = simRef.current

    if (!sim) {
      return
    }

    const move = (ev: PointerEvent) => {
      n.fx = tf.invertX(ev.offsetX)
      n.fy = tf.invertY(ev.offsetY)
      sim.alpha(0.3).restart()
    }

    const up = () => {
      n.fx = null
      n.fy = null
      window.removeEventListener("pointermove", move)
      window.removeEventListener("pointerup", up)
    }

    window.addEventListener("pointermove", move)
    window.addEventListener("pointerup", up)
  }

  // Bubbles are recomputed each tick from live node positions: a circle that
  // encloses every node sharing the primary label.
  const bubbles: Bubble[] = clustered
    ? clusterLabels.map((label) => {
        const members = nodes
          .filter((n) => n.label === label)
          .map((n) => pos.get(n.id))
          .filter((p): p is Pos => p !== undefined)

        if (!members.length) {
          return { label, cx: 0, cy: 0, r: 0 }
        }

        const cx = members.reduce((s, p) => s + p.x, 0) / members.length
        const cy = members.reduce((s, p) => s + p.y, 0) / members.length

        const r = Math.max(
          46,
          ...members.map((p) => Math.hypot(p.x - cx, p.y - cy)),
        )

        return { label, cx, cy, r: r + 34 }
      })
    : []

  return (
    <div className="relative h-full min-h-[280px] w-full overflow-hidden rounded-lg border border-line bg-panel">
      <svg ref={svgRef} className="h-full w-full">
        <defs>
          <marker
            id="arrow"
            viewBox="0 0 10 10"
            refX="20"
            refY="5"
            markerWidth="7"
            markerHeight="7"
            orient="auto-start-reverse"
          >
            <path d="M0,0 L10,5 L0,10 z" fill="var(--color-muted)" />
          </marker>
        </defs>
        <g transform={tf.toString()}>
          {bubbles.map((b) => {
            const h = labelHue(b.label)

            return (
              <g key={`bubble:${b.label}`} className="pointer-events-none">
                <circle
                  cx={b.cx}
                  cy={b.cy}
                  r={b.r}
                  fill={`hsl(${h} 70% 60% / 0.06)`}
                  stroke={`hsl(${h} 70% 65% / 0.4)`}
                  strokeWidth={1.5}
                />
                <text
                  x={b.cx}
                  y={b.cy - b.r - 6}
                  textAnchor="middle"
                  fontSize={13}
                  fontWeight={600}
                  fill={`hsl(${h} 70% 72%)`}
                  className="select-none"
                >
                  {b.label}
                </text>
              </g>
            )
          })}
          {links.map((l) => {
            const s = nodeById.get(l.from)
            const t = nodeById.get(l.to)

            if (!s || !t) {
              return null
            }

            const a = posOf(pos, s)
            const b = posOf(pos, t)

            return (
              <line
                key={l.key}
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
                stroke="var(--color-muted)"
                strokeOpacity={0.5}
                strokeWidth={1.2}
                strokeDasharray={l.dashed ? "4 3" : undefined}
                markerEnd="url(#arrow)"
              />
            )
          })}
          {nodes.map((n) => (
            <g
              key={n.id}
              transform={`translate(${posOf(pos, n).x},${posOf(pos, n).y})`}
              className="cursor-pointer"
              onPointerDown={drag(n)}
              onClick={() => {
                onSelect(n.id)
              }}
            >
              <circle
                r={9}
                fill={color(n.status)}
                stroke="var(--color-bg)"
                strokeWidth={2}
              />
              <text
                x={12}
                y={4}
                fontSize={11}
                fill="var(--color-text)"
                className="font-mono select-none"
              >
                {n.id}
              </text>
            </g>
          ))}
        </g>
      </svg>
      <Legend nodes={nodes} />
      <div className="absolute bottom-3 left-3 flex gap-2">
        <button
          type="button"
          onClick={() => {
            setTf(zoomIdentity)
          }}
          className="rounded-md border border-line bg-bg/80 px-2 py-1 text-xs text-muted hover:text-text"
        >
          reset view
        </button>
        {canCluster ? (
          <button
            type="button"
            onClick={onToggleCluster}
            className={`rounded-md border px-2 py-1 text-xs ${
              clustered
                ? "border-accent bg-accent/15 text-accent"
                : "border-line bg-bg/80 text-muted hover:text-text"
            }`}
          >
            cluster by label
          </button>
        ) : null}
      </div>
    </div>
  )
}

function Legend({ nodes }: { nodes: Node[] }) {
  const { statuses, color } = useStatusMeta()
  const present = new Set(nodes.map((n) => n.status))

  const items = [
    ...CORE_STATUSES,
    ...statuses
      .map((s) => s.name)
      .filter(
        (name) =>
          !CORE_STATUS_SET.has(name) && name !== "finding" && present.has(name),
      ),
  ]

  return (
    <div className="absolute top-3 right-3 max-h-[70%] overflow-auto rounded-md border border-line bg-bg/80 px-3 py-2 text-xs">
      {items.map((s) => (
        <div key={s} className="flex items-center gap-2 py-0.5">
          <span
            className="inline-block h-2.5 w-2.5 rounded-full"
            style={{ background: color(s) }}
          />
          <span className="text-muted">{statusLabel(s)}</span>
        </div>
      ))}
    </div>
  )
}
