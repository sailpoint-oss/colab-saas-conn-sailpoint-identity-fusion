# Delta for ubiquitous-language

## ADDED Requirements

### Requirement: Glossary incremental counter registry sync entry

The ubiquitous-language glossary SHALL define **Incremental counter registry sync** as a once-per-run step that raises single-attribute incremental Unique counters from the in-memory registered-value set and persisted `fusionState` before Output mints new values. The entry SHALL state that RFC UUID-shaped registered values SHALL NOT raise the counter floor. The entry SHALL state that sync runs after Process-phase registration on account-list aggregations.

#### Scenario: Glossary lists incremental counter registry sync

- **WHEN** the ubiquitous-language spec is read
- **THEN** an **Incremental counter registry sync** entry SHALL describe sync before Output JIT generation
- **AND** the entry SHALL distinguish sync from per-account preserve during `refreshUniqueAttributes`

## MODIFIED Requirements

### Requirement: Glossary incremental counter entry names the per-base option

The **Incremental counter** glossary entry SHALL state that **Use incremental counter?** keeps one persistent counter for the attribute unless **Per base value counter?** is on. The entry SHALL state that account-list aggregations run **incremental counter registry sync** after unique values are registered and before Output generates new incremental values. The entry SHALL state that global incremental generation does not retry on registry collision and does not use `maxAttempts`.

#### Scenario: Incremental counter entry mentions registry sync

- **WHEN** the **Incremental counter** glossary entry is read
- **THEN** it SHALL name **incremental counter registry sync**
- **AND** it SHALL state that collision retries apply to collision-based disambiguation, not to global incremental counters