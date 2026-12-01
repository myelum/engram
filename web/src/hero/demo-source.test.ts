import { expect, test } from "bun:test";
import { blobHash, CHANGED_HASH, THEN_HASH } from "./demo-source.ts";

// Expected values come from `git hash-object --stdin`.
test("blobHash matches git for the demo file and edge lengths", () => {
  expect(THEN_HASH).toBe("778a039188ddf868b8868eb5152f76dc30623947");
  expect(CHANGED_HASH).toBe("028beab48a85981f70399a0aa3e8b841d5885df5");
  expect(blobHash("")).toBe("e69de29bb2d1d6434b8b29ae775ad8c2e48c5391");
  for (const text of ["x".repeat(55), "x".repeat(56), "x".repeat(200), "é ≠ ↻\n"]) {
    const git = Bun.spawnSync(["git", "hash-object", "--stdin"], { stdin: Buffer.from(text) });
    expect(blobHash(text)).toBe(git.stdout.toString().trim());
  }
});
