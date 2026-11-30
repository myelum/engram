/** A column of chapter ticks on wide screens, showing where the reader is. */

import { useEffect, useState } from "react";
import { CHAPTERS } from "../lib/content.ts";

export function ChapterRail() {
  const [active, setActive] = useState("");

  useEffect(() => {
    let frame = 0;
    const measure = (): void => {
      frame = 0;
      let current = "";
      for (const chapter of CHAPTERS) {
        const top =
          document.getElementById(chapter.id)?.getBoundingClientRect().top ??
          Number.POSITIVE_INFINITY;
        if (top < window.innerHeight * 0.5) current = chapter.id;
      }
      setActive(current);
    };
    const schedule = (): void => {
      frame ||= requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener("scroll", schedule, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
    };
  }, []);

  return (
    <nav className="rail" aria-label="Reading position" data-shown={active !== ""}>
      {CHAPTERS.map((chapter) => (
        <a
          key={chapter.id}
          href={`#${chapter.id}`}
          aria-current={chapter.id === active ? "true" : undefined}
        >
          <span>{chapter.label}</span>
        </a>
      ))}
    </nav>
  );
}
