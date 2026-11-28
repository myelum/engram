/**
 * Real-time Ticketing & Live Agent Fleet Mission Control page (`/tickets`).
 * Streams live snapshots over SSE, supports project switching, Epic/Priority/Search filtering,
 * Stage Board Kanban, Interactive Dependency DAG, Handoffs & Pinned Memories, and Ticket Inspector.
 */

import { BookOpen, Columns3, GitFork, RotateCcw, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { OverviewPayload, PriorityLabel, ProjectDetailPayload } from "../../server/types.ts";
import { AgentFleetStrip } from "../components/AgentFleetStrip.tsx";
import { DependencyDag } from "../components/DependencyDag.tsx";
import { HandoffsMemoriesPanel } from "../components/HandoffsMemoriesPanel.tsx";
import { ProjectBar } from "../components/ProjectBar.tsx";
import { StageBoard } from "../components/StageBoard.tsx";
import { TicketInspector } from "../components/TicketInspector.tsx";

type ConsoleViewMode = "board" | "dag" | "knowledge";

type MissionControlPageProps = {
  readonly overview: OverviewPayload | null;
  readonly detail: ProjectDetailPayload | null;
  readonly nowSecs: number;
  readonly error: string | null;
  readonly onSelectProject: (slug: string) => void;
};

export function MissionControlPage({
  overview,
  detail,
  nowSecs,
  error,
  onSelectProject,
}: MissionControlPageProps) {
  const [viewMode, setViewMode] = useState<ConsoleViewMode>("board");
  const [epicFilter, setEpicFilter] = useState<string>("ALL");
  const [priorityFilter, setPriorityFilter] = useState<PriorityLabel | "ALL">("ALL");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [selectedStoryId, setSelectedStoryId] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Keyboard shortcut `/` focuses search when not typing in an input.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const inInput =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT";
      if (event.key === "/" && !inInput) {
        event.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const filteredStories = useMemo(() => {
    if (!detail) return [];
    const q = searchQuery.trim().toLowerCase();
    return detail.stories.filter((story) => {
      if (epicFilter !== "ALL" && story.epic !== epicFilter) return false;
      if (priorityFilter !== "ALL" && story.priorityLabel !== priorityFilter) return false;
      if (q.length > 0) {
        const haystack =
          `${story.id} ${story.title} ${story.epic} ${story.owner ?? ""}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [detail, epicFilter, priorityFilter, searchQuery]);

  const selectedStory = useMemo(() => {
    if (!detail || !selectedStoryId) return null;
    return detail.stories.find((s) => s.id === selectedStoryId) ?? null;
  }, [detail, selectedStoryId]);

  const hasFilters = epicFilter !== "ALL" || priorityFilter !== "ALL" || searchQuery.trim() !== "";

  if (!detail || !overview) {
    return (
      <main className="console">
        <div className="project-bar">
          <div>
            <h1 style={{ fontFamily: "var(--font-display)", fontSize: "1.4rem" }}>
              Connecting to Engram Mission Control…
            </h1>
            <p
              style={{
                color: "var(--text-secondary)",
                fontSize: "var(--text-sm)",
                marginTop: "0.35rem",
              }}
            >
              {error ?? "Subscribing to read-only SQLite WAL telemetry over /api/stream."}
            </p>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="console">
      <header className="console-masthead">
        <div>
          <p className="section__kicker">Project workspace</p>
          <h1 className="console-heading">Mission control</h1>
        </div>
        <p className="workspace-summary">
          <strong>{detail.stories.length}</strong> stories <span> / </span>{" "}
          <strong>{detail.activeClaims.length}</strong> active claims
        </p>
      </header>

      <ProjectBar
        projects={overview.projects}
        activeDetail={detail}
        onSelectProject={(slug) => {
          setEpicFilter("ALL");
          setSelectedStoryId(null);
          onSelectProject(slug);
        }}
      />

      {/* View Switcher & Instant Filter Bar */}
      <section className="toolbar" aria-label="View mode and ticket filters">
        <div className="toolbar__views" role="tablist" aria-label="Mission control views">
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "board"}
            className={`view-btn ${viewMode === "board" ? "view-btn--active" : ""}`}
            onClick={() => setViewMode("board")}
          >
            <Columns3 size={15} aria-hidden="true" />
            <span>Tickets</span>
            <span className="chip">{filteredStories.length}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "dag"}
            className={`view-btn ${viewMode === "dag" ? "view-btn--active" : ""}`}
            onClick={() => setViewMode("dag")}
          >
            <GitFork size={15} aria-hidden="true" />
            <span>Dependencies</span>
            <span className="chip">{detail.edges.length}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "knowledge"}
            className={`view-btn ${viewMode === "knowledge" ? "view-btn--active" : ""}`}
            onClick={() => setViewMode("knowledge")}
          >
            <BookOpen size={15} aria-hidden="true" />
            <span>Memory</span>
            <span className="chip chip--accent">
              {detail.project.openHandoffs}/{detail.memories.length}
            </span>
          </button>
        </div>

        <div className="toolbar__filters">
          <label className="filter-field" htmlFor="ticket-search">
            <Search size={15} style={{ color: "var(--text-muted)" }} aria-hidden="true" />
            <span className="sr-only">Search tickets</span>
            <input
              ref={searchInputRef}
              id="ticket-search"
              type="search"
              className="filter-input"
              placeholder="Filter stories… (/)"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </label>

          <label htmlFor="epic-filter" className="sr-only">
            Filter by epic
          </label>
          <select
            id="epic-filter"
            className="filter-select"
            value={epicFilter}
            onChange={(e) => setEpicFilter(e.target.value)}
          >
            <option value="ALL">All Epics ({detail.epics.length})</option>
            {detail.epics.map((epic) => (
              <option key={epic.id} value={epic.id}>
                {epic.id} ({epic.storyCount})
              </option>
            ))}
          </select>

          <label htmlFor="priority-filter" className="sr-only">
            Filter by priority
          </label>
          <select
            id="priority-filter"
            className="filter-select"
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value as PriorityLabel | "ALL")}
          >
            <option value="ALL">All Priorities</option>
            <option value="P0">P0 · Critical (3)</option>
            <option value="P1">P1 · High (2)</option>
            <option value="P2">P2 · Normal (1)</option>
            <option value="P3">P3 · Low (0)</option>
          </select>

          {hasFilters ? (
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={() => {
                setEpicFilter("ALL");
                setPriorityFilter("ALL");
                setSearchQuery("");
              }}
            >
              <RotateCcw size={13} aria-hidden="true" />
              <span>Reset</span>
            </button>
          ) : null}
        </div>
      </section>

      {viewMode === "board" ? (
        <StageBoard
          key={detail.project.slug}
          filterKey={JSON.stringify([epicFilter, priorityFilter, searchQuery])}
          stories={filteredStories}
          onSelectStory={setSelectedStoryId}
        />
      ) : null}

      {viewMode === "dag" ? (
        <DependencyDag
          stories={filteredStories}
          edges={detail.edges}
          onSelectStory={(storyId) => setSelectedStoryId(storyId)}
        />
      ) : null}

      {viewMode === "knowledge" ? (
        <HandoffsMemoriesPanel
          handoffs={detail.handoffs}
          memories={detail.memories}
          onSelectStory={(storyId) => setSelectedStoryId(storyId)}
        />
      ) : null}

      <details className="fleet-fold">
        <summary>
          Agent activity <span>{detail.activeClaims.length} active</span>
        </summary>
        <AgentFleetStrip
          activeClaims={detail.activeClaims}
          recentActivity={detail.recentActivity}
          nowSecs={nowSecs}
          onSelectStory={(storyId) => setSelectedStoryId(storyId)}
        />
      </details>
      <TicketInspector
        story={selectedStory}
        epics={detail.epics}
        memories={detail.memories}
        handoffs={detail.handoffs}
        activity={detail.recentActivity}
        nowSecs={nowSecs}
        onClose={() => setSelectedStoryId(null)}
        onSelectStory={(storyId) => setSelectedStoryId(storyId)}
      />
    </main>
  );
}
