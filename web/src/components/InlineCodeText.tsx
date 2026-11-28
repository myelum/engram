/**
 * Renders prose containing backtick-delimited technical identifiers (e.g. `engram.db`, `gix`)
 * as styled semantic `<code>` elements with zero raw backticks in visible copy.
 */

import { Fragment } from "react";

type InlineCodeTextProps = {
  readonly text: string;
};

/** Splits backtick-wrapped segments into inline monospace `<code>` spans. */
export function InlineCodeText({ text }: InlineCodeTextProps) {
  const parts = text.split(/(`[^`]+`)/g);
  return (
    <>
      {parts.map((part, idx) => {
        if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
          return (
            <code key={`${idx}-${part}`} className="inline-code mono">
              {part.slice(1, -1)}
            </code>
          );
        }
        return <Fragment key={`${idx}-${part}`}>{part}</Fragment>;
      })}
    </>
  );
}
