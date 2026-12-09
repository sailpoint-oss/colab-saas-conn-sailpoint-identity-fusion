## Implementation

- [x] 1.1 Add `syncIncrementalCountersFromRegistry()` on `DefinitionService` with floor `max(persisted, |registry|, counter-like max suffix)` and RFC UUID exclusion for counter-like classification
- [x] 1.2 Replace `generateWithIncrementalCounter` retry loop with single increment / evaluate / register; log error on collision; ignore `maxAttempts` for this path
- [x] 1.3 Remove or no-op unscoped `seedIncrementalCounterFromExistingValue` on preserve path for global incremental
- [x] 1.4 Wire account-list Process → sync → Output in `accountListPhases.ts` (or `FusionService`); call sync on single-account paths that register then refresh when needed
- [x] 1.5 Unit tests: registry sync (empty state + high suffix, UUID ignored, persisted wins); single-attempt incremental collision; preserve does not seed; identity safe default with skip on/off after collision
- [x] 1.6 Update scenario or integration tests if Fujifilm-style recordings are referenced in-repo

## Documentation

- [x] 2.1 Document incremental counter registry sync and single-attempt behavior in attribute-definition guide (`docs/guides/define.md` or successor) — note `maxAttempts` applies to collision disambiguation only
- [x] 2.2 Run `npm run lint:markdown` and `npm run lint:docs-guides` when docs change

## Changelog

- [x] 3.1 Add `CHANGELOG.md` entry under current package version for behavior change (incremental counter sync, no retry, no UUID tail seeding)