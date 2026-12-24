# OMP Voice Coding Assistant

## Commands

```sh
bun install --frozen-lockfile
bun run test
bun run check
omp --extension ./index.ts
```

Use OMP 19.8.6 and Bun 1.4.4+. Alternatively link this package once with `omp plugin link`; never load it twice.

## Boundaries

- Read the [README](./README.md) for this repository's supported commands and privacy boundaries. Optional family-wide guidance is in the public [umbrella](https://github.com/chirag127/omp-extensions); this child can be cloned and developed independently.
- Work from this repository, preserve unrelated changes, and commit only assigned changes. Keep tests offline and run the scoped tests and type check for affected code before publishing.
- This leaf owns provider adapters, audio, lifecycle, and coding correlation. Finish child commits before an authorized umbrella gitlink update.
- Keep the normal composer available. Do not replace or invoke the built-in `/live` UI or require a Python bridge or patched executable.
- Keep UI in the main TUI. Preserve lifecycle cleanup, bounded queues, finite recovery, and fail-closed attribution for mixed coding input.
- Do not replay uncertain sends or claim that stopping cancels admitted coding work.
- Tests must not contact providers or open microphones. Offline checks do not prove model access, billing, hardware audio, or end-to-end interoperability.
- Actual calls disclose audio and coding context and may incur charges; do not start them without authorization.
