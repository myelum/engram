## Summary

<!-- Describe what this PR changes and why. Link related issues or specs. -->

## Verification

- [ ] `cargo fmt --all -- --check`
- [ ] `cargo clippy --all-targets -- -D warnings`
- [ ] `cargo nextest run`
- [ ] `cargo deny check`
- [ ] Adapter tests run if `adapters/` changed (`python3 -m unittest discover -s adapters/claude-code -p 'test_*.py' -v`, `adapters/test-*.sh`, `bun test adapters/pi/engram-match.test.ts`)

## Checklist

- [ ] No changes to frozen v1.0 sections in `docs/ARCHITECTURE.md` (amendments only when required)
- [ ] No hardcoded personal/machine paths, emails, or secrets
- [ ] Product modules stay within `AGENTS.md` size limits (<= 450 lines target, 600 hard)
- [ ] Workflow actions remain pinned to full 40-char commit SHAs (if `.github/workflows/` changed)
