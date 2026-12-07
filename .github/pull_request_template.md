## What & why

<!-- One or two sentences. Link the issue if there is one. -->

## Checklist

- [ ] `npm run check` and `cargo clippy --all-targets -- -D warnings` pass
- [ ] `cargo test` passes (with `./scripts/dev-s3.sh up` and `eval "$(./scripts/dev-s3.sh env)"` for the S3 round-trips)
- [ ] Docs updated if behavior, commands, events or shortcuts changed (see AGENTS.md → "Keep docs in sync")
- [ ] CHANGELOG.md "Unreleased" entry added for user-visible changes
