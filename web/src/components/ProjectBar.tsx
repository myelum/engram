/**
 * Project switcher and live ledger/cache telemetry strip for Mission Control (`/tickets`).
 */

import { Cpu, Database, FileCode2, GitCommitHorizontal, Layers } from "lucide-react";
import type { ProjectDetailPayload, ProjectSummary } from "../../server/types.ts";
import { formatBucharestDateTime, formatBytes, formatNumber } from "../lib/format.ts";

type ProjectBarProps = {
  readonly projects: readonly ProjectSummary[];
  readonly activeDetail: ProjectDetailPayload;
  readonly onSelectProject: (slug: string) => void;
};

export function ProjectBar({ projects, activeDetail, onSelectProject }: ProjectBarProps) {
  const { project, worktrees } = activeDetail;

  return (
    <section className="project-bar" aria-label="Active project ledger">
      <div className="project-bar__left">
        <div className="project-switcher" role="tablist" aria-label="Discovered Engram projects">
          {projects.map((p) => {
            const isSelected = p.slug === project.slug;
            return (
              <button
                key={p.slug}
                type="button"
                role="tab"
                aria-selected={isSelected}
                className={`project-pill ${isSelected ? "project-pill--active" : ""}`}
                onClick={() => onSelectProject(p.slug)}
              >
                <span>{p.label}</span>
                <span className="chip">{p.counts.stories}</span>
                {p.counts.activeClaims > 0 ? (
                  <span className="chip chip--warn">{p.counts.activeClaims} live</span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>

      <details className="ledger-meta">
        <summary>Ledger details</summary>
        <div className="project-meta">
          <span className="project-meta__item" title={`HEAD SHA-256: ${project.headHash}`}>
            <GitCommitHorizontal size={14} aria-hidden="true" />
            <span>HEAD</span>
            <strong className="project-meta__val">{project.headShort}</strong>
            <span>#{project.headSeq}</span>
          </span>

          <span className="project-meta__item" title="Lease fencing epoch">
            <Layers size={14} aria-hidden="true" />
            <span>epoch</span>
            <strong className="project-meta__val">{project.epoch}</strong>
          </span>

          <span className="project-meta__item" title={`Worktrees: ${worktrees.join(", ")}`}>
            <Database size={14} aria-hidden="true" />
            <span>ledger</span>
            <strong className="project-meta__val">{formatBytes(project.ledgerBytes)}</strong>
          </span>

          {project.cacheStats ? (
            <span
              className="project-meta__item"
              title={`Disposable v${project.cacheStats.formatVersion} worktree cache`}
            >
              <FileCode2 size={14} aria-hidden="true" />
              <strong className="project-meta__val">
                {formatNumber(project.cacheStats.files)} files
              </strong>
              <span>·</span>
              <strong className="project-meta__val">
                {formatNumber(project.cacheStats.symbols)} sym
              </strong>
              <span>({formatBytes(project.cacheStats.bytes)})</span>
            </span>
          ) : null}

          <span className="project-meta__item">
            <Cpu size={14} aria-hidden="true" />
            <span>handoffs</span>
            <strong className="project-meta__val">{project.openHandoffs} open</strong>
          </span>
        </div>

        <div className="head-commit-line">
          <span>
            <span className="mono" style={{ color: "var(--accent-bright)", marginRight: "0.5rem" }}>
              [{project.headActor}]
            </span>
            {project.headMessage}
          </span>
          <span className="mono" style={{ color: "var(--text-muted)" }}>
            {formatBucharestDateTime(project.headAt)} EET · {worktrees.join(", ")}
          </span>
        </div>
      </details>
    </section>
  );
}
