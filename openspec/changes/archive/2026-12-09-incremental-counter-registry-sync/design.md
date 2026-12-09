## Context

`DefinitionService` keeps two structures for incremental Uniques:

1. **`connectorAttributes.fusionState`** — persisted last-issued counter(s), loaded in Prepare via `initializeCounters()`.
2. **In-memory unique registry** — all registered values for the attribute, filled during Refresh (`registerUniqueAttributes`), record registration, and successful generation.

Today, `seedIncrementalCounterFromExistingValue` runs inside `processUniqueDefinition` when an account **keeps** a value during `refreshUniqueAttributes`. It regex-matches trailing digits on **any** string, so UUIDs can raise the counter to nonsense (e.g. `675598`). Accounts that only contributed via Process registration never seed. Global `generateWithIncrementalCounter` shares the `maxAttempts` loop with collision disambiguation, advancing the counter on each collision until exhaustion, then `fusionAttributeSafeDefault` may assign a UUID for the fusion identity attribute.

Per-base incremental (`counterPerBase` on) already allocates once and fails on collision with `ConnectorError`.

## Goals / Non-Goals

**Goals:**

- One authoritative **incremental counter registry sync** per aggregation after the registry reflects Fusion + record + managed contributions for the run.
- Next counter value is plausibly above observed occupancy without parsing every historical expression.
- Global incremental: one counter step per generation attempt; no `maxAttempts` loop.
- UUID-shaped registered values MUST NOT influence the floor.
- Preserve `maxAttempts` only for collision-based disambiguation and UUID expression retry.

**Non-Goals:**

- Prove monotonicity of all historical IDs or rewrite legacy UUID rows.
- Change per-base incremental collision (`ConnectorError`) behavior.
- New connector toggle for “fail aggregation on incremental clash” (use `skipAccountsWithMissingId` + monitoring).

## Decisions

### D1: When to sync

- **Choice**: `DefinitionService.syncIncrementalCountersFromRegistry()` (name TBD) called from account-list **Process** completion (after `record-unique-registration` and managed sweeps that register uniques), before **Output** `forEachISCAccount(..., true)`.
- **Reason**: Registry is complete for values already on ISC; JIT only mints **new** IDs. Sync once, deterministically, avoids order dependence across Output batches.
- **Alternatives**: Sync inside `initializeCounters()` — registry empty. Sync per Output account — redundant and racy.

### D2: Floor computation

- **Choice**: For each single-attribute incremental definition:
  - `n = registeredValues.size`
  - `m = max(trailing integer)` over values classified **counter-like** for that definition
  - `floor = max(persisted, n, m)` written to StateWrapper if greater than current stored value
- **Counter-like**: Registered string is NOT an RFC UUID; trailing digit run parses to a positive integer; optional tighten with definition-aware check (e.g. same output transforms applied to a probe, or prefix/length heuristic documented in code). Spec requires excluding RFC UUID shape at minimum.
- **Reason**: Fujifilm: `n` alone can be 486 while max `A…` suffix is 922 — `m` is required. UUID tails must be ignored entirely.
- **User formula `x < y => x = y`**: Adopt as `floor >= n` (registry count), not `floor = n + 1` in separate arithmetic — stored semantics already issue `stored + 1` on next `getCounter()`.

### D3: Incremental generation without retries

- **Choice**: `generateWithIncrementalCounter` performs exactly one `counterFn()` call, one template evaluation, one `tryRegisterUniqueValue`. On failure, return `undefined` and log at error level with attribute and account context.
- **Reason**: Retries mask mis-synced state and cause UUID fallback after bounded scans. Operators should fix state or config.
- **Alternatives**: Throw `ConnectorError` like per-base — rejected for global incremental to allow safe-default / skip paths.

### D4: `maxAttempts` scope

- **Choice**: Only `generateWithCollisionDisambiguation` reads `maxAttempts`. Incremental global ignores the setting.
- **Reason**: Setting is documented for collision disambiguation; incremental is a sequence allocator, not a search.

### D5: Preserve-path seeding

- **Choice**: Remove `seedIncrementalCounterFromExistingValue` calls for arbitrary trailing digits. Preserve path may still register the value in the registry. Bulk sync subsumes catch-up for aggregation.
- **Reason**: Partial per-account seed during JIT caused skew; UUID poisoning came from here.

### D6: Identity attribute after incremental failure

- **Choice**: No change to `skipAccountsWithMissingId` contract. Unset fusion identity attribute after failed incremental → `fusionAttributeSafeDefault` → UUID when skip is false; suppressed output when skip is true.
- **Reason**: Matches user intent — fail visibly or self-repair per config, not hidden 20-try UUID.

## Risks / Trade-offs

- **[Risk]** `max(n, m)` still below next free slot when IDs have large gaps but low count — **Mitigation**: `m` from counter-like max suffix; operators can fix `fusionState` manually; optional future expression-aware classifier.
- **[Risk]** Single-attempt exposes latent collisions after bad manual data — **Mitigation**: Explicit error log; UUID or skip per config instead of silent retry storm.
- **[Trade-off]** Registry sync scans all registered values once per attribute per run — acceptable vs full aggregation cost.

## Migration Plan

Behavior change only. No `fusionState` schema migration. Tenants with UUID fusion identity values from the old path need data remediation outside this change.

## Open Questions

- None blocking spec (hard-fail aggregation flag deferred).