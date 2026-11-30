/** A shell command with a copy button that says whether it copied. */

import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";

export function CommandLine({ command }: { readonly command: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");

  useEffect(() => {
    if (state === "idle") return;
    const timer = window.setTimeout(() => setState("idle"), 1800);
    return () => window.clearTimeout(timer);
  }, [state]);

  const copy = (): void => {
    navigator.clipboard.writeText(command).then(
      () => setState("copied"),
      () => setState("failed"),
    );
  };

  return (
    <div className="command">
      <code>{command}</code>
      <button type="button" className="icon-button" onClick={copy} aria-label={`Copy ${command}`}>
        {state === "copied" ? (
          <Check size={16} strokeWidth={1.8} />
        ) : (
          <Copy size={16} strokeWidth={1.5} />
        )}
      </button>
      <span className="command-state" role="status">
        {state === "copied" ? "Copied" : state === "failed" ? "Select and copy the command" : ""}
      </span>
    </div>
  );
}
