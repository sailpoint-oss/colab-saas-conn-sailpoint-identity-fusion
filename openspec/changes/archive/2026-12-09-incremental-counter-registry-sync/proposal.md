## Why

Global incremental Unique attributes (`useIncrementalCounter` on, `counterPerBase` off) can emit RFC UUIDs for the fusion identity attribute when `fusionState` is empty or stale but the in-memory unique registry already holds hundreds of issued values. Per-account trailing-digit seeding runs only on the preserve path during JIT refresh, does not run for registry-only registration during Process, and treats any trailing digits (including inside UUIDs) as counter evidence. A `maxAttempts` retry loop on incremental generation burns a handful of counter steps then falls through to `crypto.randomUUID()` when collisions persist.

## What Changes

- **`definition-service`**: Add **incremental counter registry sync** before Output unique generation; compute a floor from registry size and counter-like registered values; stop applying `maxAttempts` to global incremental generation (single allocate, evaluate, register); stop raising the counter from arbitrary trailing digits on preserved values.
- **`definition-service`**: Clarify post-failure behavior for fusion identity attribute — unset generation then existing safe default (`skipAccountsWithMissingId` / UUID) so tenants either self-repair or suppress accounts instead of hiding collisions behind 20 silent retries.
- **`fusion-service`**: Account-list aggregation SHALL invoke registry sync after Process registration and before Output JIT streaming.
- **`ubiquitous-language`**: Promote **Incremental counter registry sync**.

## Capabilities

### New Capabilities

- None (extends incremental counter behavior under `definition-service`).

### Modified Capabilities

- `definition-service`: Registry sync, incremental single-attempt generation, collision semantics split from disambiguation retries, core-schema outcomes after incremental failure.
- `fusion-service`: Account-list phase ordering for sync.
- `ubiquitous-language`: **Incremental counter registry sync** entry.

## Impact

- `src/services/definitionService/definitionService.ts`, `stateWrapper.ts`, tests under `src/services/definitionService/__tests__/`
- `src/operations/helpers/accountListPhases.ts` (or `FusionService` hook after Process)
- `openspec/specs/definition-service/spec.md`, `fusion-service/spec.md`, `ubiquitous-language/spec.md` (at archive)
- `CHANGELOG.md` when implemented