/** A searchable ticket register with stage totals and bounded, directly addressable pages. */
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import type { StoryItem, TicketStage } from "../../server/types.ts";

const stages = {
  all: "All",
  ready: "Ready",
  doing: "In progress",
  blocked: "Blocked",
  done: "Done",
} as const;
const pageSize = 8;
type Stage = TicketStage | "all";
type Props = {
  readonly filterKey: string;
  readonly stories: readonly StoryItem[];
  readonly onSelectStory: (id: string) => void;
};

/** Filters the complete result set before paging so every matching story stays reachable. */
export function StageBoard({ stories, onSelectStory, filterKey }: Props) {
  const [stage, setStage] = useState<Stage>(() => {
    const initial = new URLSearchParams(window.location.search).get("stage");
    return initial && Object.hasOwn(stages, initial) ? (initial as Stage) : "all";
  });
  const matching = stage === "all" ? stories : stories.filter((story) => story.stage === stage);
  return (
    <section className="register" aria-label="Ticket register">
      <fieldset className="stage-strip" aria-label="Ticket stage">
        {(Object.keys(stages) as Stage[]).map((key) => (
          <button
            type="button"
            key={key}
            aria-pressed={key === stage}
            onClick={() => {
              setStage(key);
            }}
          >
            {stages[key]}{" "}
            <b>
              {key === "all"
                ? stories.length
                : stories.filter((story) => story.stage === key).length}
            </b>
          </button>
        ))}
      </fieldset>
      <TicketPage key={stage + filterKey} matching={matching} onSelectStory={onSelectStory} />
    </section>
  );
}

/** Keeps the current page stable during telemetry refreshes and bounds it to existing results. */
function TicketPage({
  matching,
  onSelectStory,
}: {
  matching: readonly StoryItem[];
  onSelectStory: Props["onSelectStory"];
}) {
  const [requestedPage, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(matching.length / pageSize));
  const page = Math.min(requestedPage, pages);
  const offset = (page - 1) * pageSize;
  return (
    <>
      <div className="register-tools">
        <span aria-live="polite">
          {matching.length
            ? `${offset + 1}–${Math.min(offset + pageSize, matching.length)} of ${matching.length}`
            : "0 tickets"}
        </span>
        {pages > 1 && (
          <div className="page-controls">
            <button
              type="button"
              aria-label="Previous page"
              disabled={page === 1}
              onClick={() => setPage(page - 1)}
            >
              <ChevronLeft size={16} />
            </button>
            <select
              aria-label="Ticket page"
              value={page}
              onChange={(e) => setPage(Number(e.target.value))}
            >
              {Array.from({ length: pages }, (_, i) => (
                <option key={i + 1} value={i + 1}>
                  Page {i + 1} / {pages}
                </option>
              ))}
            </select>
            <button
              type="button"
              aria-label="Next page"
              disabled={page === pages}
              onClick={() => setPage(page + 1)}
            >
              <ChevronRight size={16} />
            </button>
          </div>
        )}
      </div>
      {matching.slice(offset, offset + pageSize).map((story) => (
        <button
          className="register-row"
          type="button"
          key={story.id}
          onClick={() => onSelectStory(story.id)}
        >
          <span className="register-id">{story.id}</span>
          <span className="register-title">{story.title}</span>
          <span className="register-stage" data-stage={story.stage}>
            {stages[story.stage]}
          </span>
          <span className={`chip chip--${story.priorityLabel.toLowerCase()}`}>
            {story.priorityLabel}
          </span>
          <ChevronRight size={14} aria-hidden="true" />
        </button>
      ))}
      {!matching.length && (
        <p className="register-empty">No tickets match this stage and the current filters.</p>
      )}
    </>
  );
}
