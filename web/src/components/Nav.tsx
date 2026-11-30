/** Top bar: brand, chapter links, theme toggle. Becomes a menu sheet on narrow screens. */

import { Menu, Moon, Sun, X } from "lucide-react";
import { useEffect, useState } from "react";
import { CHAPTERS } from "../lib/content.ts";
import { Mark } from "./Mark.tsx";

type Props = {
  readonly theme: "dark" | "light";
  readonly onToggleTheme: () => void;
};

export function Nav({ theme, onToggleTheme }: Props) {
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && setOpen(false);
    // Following any link in the bar closes the menu sheet.
    const onClick = (event: MouseEvent) =>
      event.target instanceof Element && event.target.closest(".nav a") && setOpen(false);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("keydown", onKey);
    document.addEventListener("click", onClick);
    return () => {
      document.removeEventListener("click", onClick);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  const other = theme === "dark" ? "light" : "dark";

  return (
    <header className="nav" data-scrolled={scrolled} data-open={open}>
      <a className="nav-brand" href="#top">
        <Mark />
        <span>engram</span>
      </a>
      <nav id="chapters-nav" className="nav-links" aria-label="Chapters">
        {CHAPTERS.map((chapter) => (
          <a key={chapter.id} href={`#${chapter.id}`}>
            {chapter.label}
          </a>
        ))}
      </nav>
      <div className="nav-actions">
        <button
          type="button"
          className="icon-button"
          onClick={onToggleTheme}
          aria-label={`Switch to ${other} theme`}
        >
          {theme === "dark" ? (
            <Sun size={18} strokeWidth={1.5} />
          ) : (
            <Moon size={18} strokeWidth={1.5} />
          )}
        </button>
        <a className="button button-solid nav-cta" href="#start">
          Get started
        </a>
        <button
          type="button"
          className="icon-button nav-menu"
          aria-expanded={open}
          aria-controls="chapters-nav"
          aria-label={open ? "Close menu" : "Open menu"}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? <X size={20} strokeWidth={1.5} /> : <Menu size={20} strokeWidth={1.5} />}
        </button>
      </div>
    </header>
  );
}
