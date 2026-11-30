/** A chapter headline that rises word by word, once, when it first comes into view. */

import { useRef } from "react";
import { useInView } from "../hooks/useInView.ts";

type Props = {
  readonly text: string;
  readonly id?: string;
  readonly level?: 1 | 2;
};

export function Heading({ text, id, level = 2 }: Props) {
  const ref = useRef<HTMLHeadingElement>(null);
  const seen = useInView(ref, 0.35);
  const Tag = level === 1 ? "h1" : "h2";

  return (
    <Tag ref={ref} id={id} className="display rise" data-seen={seen}>
      {text.split(" ").map((word, i) => (
        <span key={`${word}-${i}`}>
          <span className="rise-word">
            <span style={{ transitionDelay: `${i * 55}ms` }}>{word}</span>
          </span>{" "}
        </span>
      ))}
    </Tag>
  );
}
