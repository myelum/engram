/**
 * Minimal gateway card served when visiting `/tickets` on the public showcase domain.
 * Guides operators smoothly to private Mission Control inside Cockpit behind Keyring.
 */

import { ArrowLeft, ArrowUpRight, ShieldCheck } from "lucide-react";
import { COCKPIT_MISSION_CONTROL_URL } from "../lib/showcase-data.ts";

type TicketsGatewayProps = {
  readonly onReturnHome: () => void;
};

/** Renders the refined `/tickets` redirect gateway pointing to Cockpit Mission Control. */
export function TicketsGateway({ onReturnHome }: TicketsGatewayProps) {
  return (
    <main className="gateway-page">
      <section className="gateway-card glass-panel" aria-labelledby="gateway-title">
        <span className="chip chip--accent mono">
          <ShieldCheck size={14} aria-hidden="true" />
          <span>Keyring-Protected Control Plane</span>
        </span>

        <h1 id="gateway-title" className="gateway-title">
          Mission Control has moved to Cockpit.
        </h1>

        <p className="gateway-desc">
          Live ticket boards, fenced agent leases, handoff notes, and repository activity now live
          inside Cockpit behind Keyring, keeping this domain focused as Engram&apos;s public product
          showcase.
        </p>

        <div className="gateway-actions">
          <a
            href={COCKPIT_MISSION_CONTROL_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn--primary btn--lg"
          >
            <span>Open Cockpit Mission Control</span>
            <ArrowUpRight size={17} aria-hidden="true" />
          </a>

          <a
            href="/"
            className="btn btn--ghost btn--lg"
            onClick={(event) => {
              if (
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey ||
                event.button !== 0
              ) {
                return;
              }
              event.preventDefault();
              onReturnHome();
            }}
          >
            <ArrowLeft size={16} aria-hidden="true" />
            <span>Return to Engram Showcase</span>
          </a>
        </div>
      </section>
    </main>
  );
}
