/** "Tokens to ship a verified fix" must not count runs that shipped nothing. */

import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Finding } from "./TokenTiles.tsx";

const text = (view: "both" | "deepseek" | "qwen") =>
  renderToStaticMarkup(<Finding view={view} />)
    .replace(/<[^>]+>/g, "")
    .replaceAll(" ", " ");

describe("verified-fix headline", () => {
  it("compares the tokens of passing runs only", () => {
    expect(text("deepseek")).toContain("27% more tokens than 1.4.0");
    expect(text("qwen")).toContain("23% fewer tokens than 1.4.0");
    expect(text("both")).toContain("43% fewer tokens than starting from scratch");
  });
});
