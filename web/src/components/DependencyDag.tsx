/**
 * Interactive SVG Dependency DAG View plotting Epics & Stories in topological left-to-right
 * dependency layers with curved `requires` edges, chain illumination on hover, and click-to-inspect.
 */

import { Maximize2, ZoomIn, ZoomOut } from "lucide-react";
import { useMemo, useState } from "react";
import type { EdgeItem, StoryItem } from "../../server/types.ts";
import { computeDagLayout } from "../lib/format.ts";

type DependencyDagProps = {
  readonly stories: readonly StoryItem[];
  readonly edges: readonly EdgeItem[];
  readonly onSelectStory: (storyId: string) => void;
};

function stageStrokeColor(story: StoryItem): string {
  if (story.activeClaim || story.stage === "doing") return "#F59E0B";
  if (story.stage === "blocked") return "#EF4444";
  if (story.stage === "done") return "#B9AEDF";
  return story.priority === 3 ? "#FF5A1F" : "#B9AEDF";
}

function collectChainIds(
  storyId: string,
  byId: ReadonlyMap<string, StoryItem>,
): ReadonlySet<string> {
  const result = new Set<string>([storyId]);
  const upQueue = [storyId];
  while (upQueue.length > 0) {
    const curr = upQueue.pop();
    if (!curr) continue;
    const item = byId.get(curr);
    if (!item) continue;
    for (const req of item.requires) {
      if (!result.has(req)) {
        result.add(req);
        upQueue.push(req);
      }
    }
  }
  const downQueue = [storyId];
  while (downQueue.length > 0) {
    const curr = downQueue.pop();
    if (!curr) continue;
    const item = byId.get(curr);
    if (!item) continue;
    for (const dep of item.blocks) {
      if (!result.has(dep)) {
        result.add(dep);
        downQueue.push(dep);
      }
    }
  }
  return result;
}

export function DependencyDag({ stories, edges, onSelectStory }: DependencyDagProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [zoom, setZoom] = useState<number>(1);

  const layout = useMemo(() => computeDagLayout(stories, edges), [stories, edges]);
  const storyById = useMemo(() => new Map(stories.map((s) => [s.id, s])), [stories]);
  const highlightedIds = useMemo(
    () => (hoveredId ? collectChainIds(hoveredId, storyById) : null),
    [hoveredId, storyById],
  );

  return (
    <section className="dag-shell" aria-label="Interactive ticket dependency DAG">
      <div className="dag-shell__bar">
        <div className="dag-legend">
          <span>
            <strong style={{ color: "var(--text-primary)" }}>{layout.nodes.length}</strong> nodes ·{" "}
            <strong style={{ color: "var(--text-primary)" }}>{layout.edges.length}</strong>{" "}
            dependency edges
          </span>
          <span className="chip chip--p0">P0 Ready</span>
          <span className="chip chip--ok">Ready / Done</span>
          <span className="chip chip--warn">Doing / Claimed</span>
          <span className="chip chip--danger">Blocked</span>
        </div>

        <div style={{ display: "inline-flex", gap: "0.4rem", alignItems: "center" }}>
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => setZoom((z) => Math.max(0.65, Number((z - 0.15).toFixed(2))))}
            aria-label="Zoom out graph"
          >
            <ZoomOut size={14} aria-hidden="true" />
          </button>
          <span
            className="mono"
            style={{ fontSize: "var(--text-xs)", minWidth: "42px", textAlign: "center" }}
          >
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => setZoom((z) => Math.min(1.45, Number((z + 0.15).toFixed(2))))}
            aria-label="Zoom in graph"
          >
            <ZoomIn size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => setZoom(1)}
            aria-label="Reset graph zoom"
          >
            <Maximize2 size={14} aria-hidden="true" />
            <span>Reset</span>
          </button>
        </div>
      </div>

      <div className="dag-viewport">
        {layout.nodes.length === 0 ? (
          <p className="stage-empty">No stories match the active filters.</p>
        ) : (
          <svg
            width={Math.round(layout.width * zoom)}
            height={Math.round(layout.height * zoom)}
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            role="img"
            aria-label="Directed acyclic graph of story dependencies from prerequisites to dependents"
          >
            <defs>
              <marker
                id="arrow-default"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#64748B" />
              </marker>
              <marker
                id="arrow-hot"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="7"
                markerHeight="7"
                orient="auto-start-reverse"
              >
                <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#FF8A3D" />
              </marker>
            </defs>

            {/* Curved dependency edges (requires -> story) */}
            {layout.edges.map(({ from, to, key }) => {
              const x1 = from.x + from.width;
              const y1 = from.y + from.height / 2;
              const x2 = to.x;
              const y2 = to.y + to.height / 2;
              const midX = (x1 + x2) / 2;
              const d = `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2 - 4} ${y2}`;
              const isHot = Boolean(
                highlightedIds?.has(from.story.id) && highlightedIds.has(to.story.id),
              );
              const opacity = highlightedIds === null ? 0.65 : isHot ? 1 : 0.14;
              const stroke = isHot ? "#FF8A3D" : to.story.isBlocked ? "#EF4444" : "#475569";
              return (
                <path
                  key={key}
                  d={d}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={isHot ? 2.4 : 1.5}
                  strokeDasharray={to.story.isBlocked && !isHot ? "5 4" : undefined}
                  opacity={opacity}
                  markerEnd={isHot ? "url(#arrow-hot)" : "url(#arrow-default)"}
                />
              );
            })}

            {/* Story DAG nodes */}
            {layout.nodes.map((node) => {
              const { story } = node;
              const stroke = stageStrokeColor(story);
              const isHighlighted = highlightedIds === null || highlightedIds.has(story.id);
              const truncatedTitle =
                story.title.length > 31 ? `${story.title.slice(0, 30)}…` : story.title;

              return (
                <a
                  key={story.id}
                  href={`#story-${encodeURIComponent(story.id)}`}
                  className="dag-node"
                  aria-label={`${story.id}: ${story.title}, ${story.stage}, ${story.priorityLabel}`}
                  onMouseEnter={() => setHoveredId(story.id)}
                  onMouseLeave={() => setHoveredId(null)}
                  onFocus={() => setHoveredId(story.id)}
                  onBlur={() => setHoveredId(null)}
                  onClick={(e) => {
                    e.preventDefault();
                    onSelectStory(story.id);
                  }}
                >
                  <g
                    transform={`translate(${node.x}, ${node.y})`}
                    opacity={isHighlighted ? 1 : 0.28}
                  >
                    <rect
                      width={node.width}
                      height={node.height}
                      rx={10}
                      fill="#12141B"
                      stroke={stroke}
                      strokeWidth={hoveredId === story.id ? 2.2 : 1.2}
                    />
                    <rect width={4} height={node.height} rx={2} fill={stroke} />
                    <text
                      x={14}
                      y={23}
                      fill="#F4F5F8"
                      fontFamily="JetBrains Mono, monospace"
                      fontSize="12"
                      fontWeight="700"
                    >
                      {story.id}
                    </text>
                    <text
                      x={node.width - 12}
                      y={23}
                      textAnchor="end"
                      fill={story.priority === 3 ? "#FF8A3D" : "#94A3B8"}
                      fontFamily="JetBrains Mono, monospace"
                      fontSize="11"
                      fontWeight="700"
                    >
                      {story.priorityLabel} · {story.stage.toUpperCase()}
                    </text>
                    <text x={14} y={46} fill="#CBD5E1" fontFamily="Inter, sans-serif" fontSize="12">
                      {truncatedTitle}
                    </text>
                    <text
                      x={14}
                      y={67}
                      fill="#8B95A5"
                      fontFamily="JetBrains Mono, monospace"
                      fontSize="10.5"
                    >
                      {story.epic}
                      {story.requires.length > 0 ? ` · req ${story.requires.length}` : ""}
                      {story.blocks.length > 0 ? ` · unblocks ${story.blocks.length}` : ""}
                    </text>
                  </g>
                </a>
              );
            })}
          </svg>
        )}
      </div>
    </section>
  );
}
