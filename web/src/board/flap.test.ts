import { describe, expect, it } from "bun:test";
import { DRUM, fitText, flapsBetween } from "./flap.ts";

describe("a split-flap tile", () => {
  it("does not move when the letter stays", () => {
    expect(flapsBetween("A", "A")).toEqual([]);
  });

  it("turns forward through the drum and lands on the new letter", () => {
    expect(flapsBetween("A", "D")).toEqual(["B", "C", "D"]);
  });

  it("wraps past the end of the drum instead of turning back", () => {
    const last = DRUM.at(-1) ?? "";
    expect(flapsBetween(last, "A")).toEqual([" ", "A"]);
  });

  it("shows at most the last few flaps of a long way round", () => {
    const flaps = flapsBetween("B", "A", 6);
    expect(flaps).toHaveLength(6);
    expect(flaps.at(-1)).toBe("A");
  });

  it("drops straight to a letter the drum lacks", () => {
    expect(flapsBetween("A", "é")).toEqual(["é"]);
  });
});

describe("board text", () => {
  it("is upper-cased and padded to the row width", () => {
    expect(fitText("Holds", 6)).toBe("HOLDS ");
  });

  it("is cut to the row width", () => {
    expect(fitText("cargo test retry --all", 16)).toBe("CARGO TEST RETRY");
  });
});
