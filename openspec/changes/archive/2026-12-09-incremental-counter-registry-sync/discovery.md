## Scope

Fix global (**Use incremental counter?** on, **Per base value counter?** off) `lifetimeOneId`-style sequences when `fusionState` is missing or low while hundreds of values already sit in the unique registry. In scope: registry-driven **incremental counter registry sync** before Output JIT generation, single-attempt incremental generation (no `maxAttempts` retry loop), and narrowed trailing-digit seeding so UUID-shaped values cannot inflate the counter. Out of scope: per-base incremental behavior (already single-attempt + fail), changing collision-based disambiguation retry semantics, and rewriting tenant Velocity expressions.

## Language

**Incremental counter registry sync** (`promote`):
A once-per-run step after the unique value registry is populated for aggregation Process and before Output JIT unique generation. For each single-attribute incremental Unique definition, DefinitionService raises the persisted counter floor from observed registered values so the next issued number is above occupancy.
_Avoid_: catch-up seed, trailing-digit seed (for the bulk step)

## Decisions

1. **Placement**: Run sync after Process registration (Fusion refresh register + record unique registration + managed-account registration that feeds the registry), immediately before Output streaming refreshes unique attributes. Not on the per-account preserve path during JIT alone.
2. **Floor formula** (best effort):
   - Let `persisted` be the saved counter for the attribute after `initializeCounters()`.
   - Let `n` be `|registered set|` for the attribute.
   - Let `m` be the maximum trailing integer parsed only from registered values that match the definition's **counter-like** shape (values produced by the incremental template, excluding RFC UUID-shaped strings and other non-sequential IDs).
   - Stored counter SHALL become `max(persisted, n, m)` using StateWrapper semantics where the stored number is the last issued value and the next generation uses `stored + 1`.
3. **Generation**: Global incremental SHALL allocate one counter step, evaluate once, and try register once. On collision SHALL NOT retry and SHALL NOT consume `maxAttempts`. Collision disambiguation and UUID-in-expression regeneration SHALL keep `maxAttempts`.
4. **After failed incremental generation**: Attribute generation returns unset; existing core-schema rules apply — `skipAccountsWithMissingId` false → UUID safe default on fusion identity attribute; `skipAccountsWithMissingId` true → attribute stays unset and account suppression reveals the gap. No silent multi-attempt scan that ends in UUID after 20 collisions.
5. **Preserve path**: Remove unscoped trailing-digit seeding from any kept value; optional monotonic raise only for counter-like kept values MAY remain, but registry sync is authoritative for aggregation.

## Open questions

- Whether a failed incremental generation on the fusion identity attribute SHOULD fail the entire aggregation (hard stop) in addition to UUID / skip paths — default in this change: keep configurable outcomes via `skipAccountsWithMissingId` and safe defaults, not a new global fatal flag.

## Scenarios discussed

- `fusionState: false` at run start, ~400+ `A…` IDs already registered, new non-match needs `lifetimeOneId`: sync raises floor before JIT; first generation succeeds without UUID fallback.
- Registered value `27710a7d-…-675598` (UUID): MUST NOT set counter to `675598` during sync.
- Incremental renders `A000000281` but registry already holds it: one attempt, unset ID, then UUID only if `skipAccountsWithMissingId` is false.
- Dry-run: sync and in-memory counter advance for projected Output values; no `saveState` PATCH (unchanged).