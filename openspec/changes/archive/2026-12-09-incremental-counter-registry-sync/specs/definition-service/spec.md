# Delta for definition-service

## ADDED Requirements

### Requirement: DefinitionService synchronizes single-attribute incremental counters from the unique registry

Before aggregation Output refreshes unique attributes for accounts that need new values, DefinitionService SHALL run **incremental counter registry sync** once per operation for each Unique definition with `useIncrementalCounter` true and `counterPerBase` false or omitted. Sync SHALL read the in-memory registered-value set for that attribute and the persisted counter from `StateWrapper` after `initializeCounters()`. Sync SHALL raise the stored counter when a computed floor is higher than the stored value and SHALL NOT lower the stored counter. The floor SHALL be the maximum of:

- the persisted counter for the attribute when present;
- the count of registered values for the attribute; and
- the maximum trailing positive integer parsed from registered values that are **counter-like** for that definition.

A registered value SHALL NOT be treated as counter-like when it matches an RFC UUID string shape. Sync SHALL NOT depend on which accounts ran `refreshUniqueAttributes` during Process or Output preserve paths.

#### Scenario: Empty fusion state catches up before new IDs are minted

- **GIVEN** an aggregation with no persisted counter for attribute `lifetimeOneId`
- **AND** four hundred registered counter-like values whose maximum trailing integer is nine hundred twenty-two
- **AND** the registered set size is four hundred eighty-six
- **WHEN** incremental counter registry sync runs before Output unique generation
- **THEN** the stored counter for `lifetimeOneId` SHALL be at least nine hundred twenty-two
- **AND** the next global incremental generation for `lifetimeOneId` SHALL use a number greater than nine hundred twenty-two

#### Scenario: UUID-shaped registered values do not raise the floor

- **GIVEN** a registered value whose string form is an RFC UUID ending in decimal digits six hundred seventy-five thousand five hundred ninety-eight
- **AND** no counter-like registered value has a trailing integer above five hundred
- **WHEN** incremental counter registry sync runs for that attribute
- **THEN** the UUID value SHALL NOT contribute six hundred seventy-five thousand five hundred ninety-eight to the floor
- **AND** the stored counter SHALL NOT be raised solely from that UUID

#### Scenario: Persisted counter above the floor is preserved

- **GIVEN** a persisted counter of one thousand for attribute `UID`
- **AND** a registered set whose count and counter-like maximum trailing integer are both below one thousand
- **WHEN** incremental counter registry sync runs
- **THEN** the stored counter SHALL remain one thousand

#### Scenario: Sync does not run for per-base incremental definitions

- **GIVEN** a Unique definition with `useIncrementalCounter` true and `counterPerBase` true
- **WHEN** incremental counter registry sync runs
- **THEN** that definition SHALL be skipped

### Requirement: Global incremental unique generation does not retry on registry collision

When `useIncrementalCounter` is true and `counterPerBase` is false or omitted, DefinitionService SHALL perform exactly one persistent counter increment, one template evaluation, and one registry insert attempt per account that needs a new value. When the rendered value is already registered, DefinitionService SHALL NOT retry with additional counter increments for that account and SHALL NOT apply `maxAttempts` to that generation. DefinitionService SHALL return no value from generation for that attribute on that account. `maxAttempts` SHALL apply only to collision-based disambiguation and to UUID regeneration inside expressions that reference `$UUID`.

#### Scenario: Incremental collision does not burn maxAttempts

- **GIVEN** a global incremental Unique definition with `maxAttempts` twenty
- **AND** the registry already contains the value the next counter step would render
- **WHEN** `refreshUniqueAttributes` generates a new value for an account
- **THEN** exactly one counter increment SHALL occur for that generation
- **AND** no further counter increments SHALL occur for that account on that attribute in the same refresh
- **AND** generation SHALL return unset for that attribute

#### Scenario: Collision disambiguation still uses maxAttempts

- **GIVEN** a Unique definition with `useIncrementalCounter` false
- **AND** `maxAttempts` twenty
- **WHEN** refreshUniqueAttributes generates a value that collides on the first attempt
- **THEN** DefinitionService SHALL retry with incremented collision `$counter` until success or until twenty attempts are exhausted

---

## MODIFIED Requirements

### Requirement: DefinitionService generates unique attribute values with collision handling

DefinitionService SHALL generate unique attribute values for Unique attribute definitions, using the configured uniqueness strategy (UUID, incremental counter, per-base incremental counter, or collision-based disambiguation with $counter). An incremental definition with `counterPerBase` off SHALL keep one persistent counter for the attribute and SHALL rely on **incremental counter registry sync** and persisted `fusionState` to position the counter before new values are minted; it SHALL NOT raise the counter from trailing digits on preserved values during `refreshUniqueAttributes`. An incremental definition SHALL NOT append `$counter` itself. Collision-based disambiguation SHALL still append `$counter` when the expression does not already reference `$counter` or `$UUID`.

#### Scenario: UUID-based unique attribute generated

- **GIVEN** a Unique definition with expression containing $UUID
- **WHEN** refreshUniqueAttributes evaluates the definition
- **THEN** a v4 UUID SHALL be generated and injected into the context as $UUID
- **AND** if the generated value collides, a new UUID SHALL be generated

#### Scenario: Collision-based unique attribute with $counter

- **GIVEN** a Unique definition with expression that generates a colliding value
- **WHEN** refreshUniqueAttributes evaluates the definition
- **THEN** $counter SHALL be appended and incremented until a unique value is found
- **AND** $counter on the first attempt SHALL be the empty string

#### Scenario: Incremental counter unique attribute

- **GIVEN** a Unique definition with useIncrementalCounter enabled and counterPerBase off
- **WHEN** refreshUniqueAttributes evaluates the definition for an account that needs a new value
- **THEN** the persistent attribute counter SHALL increment once for that generation
- **AND** the generated value SHALL incorporate that incremented counter

#### Scenario: Kept incremental value does not seed the counter during preserve

- **GIVEN** an incremental Unique definition with counterPerBase off
- **AND** an account keeps a counter-like value whose trailing number is higher than the saved attribute counter
- **WHEN** that account is reprocessed during refreshUniqueAttributes and keeps the value
- **THEN** the saved attribute counter SHALL NOT be raised from that value during preserve
- **AND** incremental counter registry sync SHALL remain responsible for catch-up before Output generation

### Requirement: DefinitionService ensures core schema attributes are never empty

DefinitionService SHALL guarantee that fusionIdentityAttribute and fusionDisplayAttribute always have values, falling back to generated UUIDs or account names when no definition produces a value. When a global incremental Unique definition is configured for fusionIdentityAttribute and generation returns unset after a registry collision, the fusion identity attribute SHALL follow the same safe-default and `skipAccountsWithMissingId` rules as when no definition produces a value. Incremental collision SHALL NOT trigger additional generation attempts before those rules run.

#### Scenario: Identity attribute falls back to UUID

- **GIVEN** a FusionAccount with no definition producing an identity attribute value
- **WHEN** ensureCoreSchemaAttributes is called
- **THEN** a v4 UUID SHALL be assigned to fusionIdentityAttribute

#### Scenario: Display attribute falls back to account name

- **GIVEN** a FusionAccount with no definition producing a display attribute value
- **WHEN** ensureCoreSchemaAttributes is called
- **THEN** the account name SHALL be assigned to fusionDisplayAttribute

#### Scenario: Incremental collision on fusion identity attribute with skip off uses UUID safe default

- **GIVEN** fusionIdentityAttribute is backed by a global incremental Unique definition
- **AND** `skipAccountsWithMissingId` is false
- **AND** generation returned unset because the rendered incremental value was already registered
- **WHEN** ensureCoreSchemaAttributes runs
- **THEN** fusionIdentityAttribute SHALL receive a v4 UUID safe default

#### Scenario: Incremental collision on fusion identity attribute with skip on stays unset

- **GIVEN** fusionIdentityAttribute is backed by a global incremental Unique definition
- **AND** `skipAccountsWithMissingId` is true
- **AND** generation returned unset because the rendered incremental value was already registered
- **WHEN** ensureCoreSchemaAttributes runs
- **THEN** fusionIdentityAttribute SHALL remain unset

### Requirement: Unique generation holds the unique registry lock only for membership check and insert

When `refreshUniqueAttributes` generates a new unique attribute value, Velocity evaluation (including `$UUID` injection and `$counter` substitution) SHALL run outside `locks.withLock` for key `unique:${definition.name}`. That lock SHALL cover only reading and updating the in-memory registered-value set for that attribute (check absence, then add, or observe collision). Collision-based disambiguation retries SHALL re-evaluate outside the lock and re-enter the lock for the next membership attempt. Global incremental generation SHALL use exactly one counter increment and one membership attempt per account and attribute. Incremental counter increments SHALL use the existing counter lock and SHALL NOT extend the unique-registry lock across template evaluation. Collision disambiguation semantics SHALL remain: first collision-strategy attempt uses empty `$counter`; generation stops after the configured `maxAttempts`. Existing unique values SHALL still be preserved when the account is not reset.

#### Scenario: Template evaluation is not inside the unique registry lock

- **GIVEN** a Unique definition whose Velocity expression reads current attributes
- **WHEN** `refreshUniqueAttributes` generates a new value
- **THEN** `evaluateAttributeTemplate` SHALL run while `unique:${definition.name}` is not held
- **AND** the generated value SHALL still be added to the registered set before the method returns success

#### Scenario: Collision still disambiguates under a short lock

- **GIVEN** a Unique definition that collides on the first rendered value
- **WHEN** `refreshUniqueAttributes` retries with `$counter`
- **THEN** the first attempt SHALL use empty `$counter`
- **AND** a later attempt SHALL produce a value not already in the registered set
- **AND** each membership check/insert SHALL occur under `unique:${definition.name}`

#### Scenario: Concurrent Output-batch generation does not duplicate values

- **GIVEN** two Fusion accounts in the same Output batch that both need a new value for the same Unique attribute
- **WHEN** `refreshUniqueAttributes` runs concurrently for both
- **THEN** the two stored attribute values SHALL be distinct
- **AND** both values SHALL be present in the registered set

#### Scenario: Existing unique values remain preserved

- **GIVEN** an existing Fusion account with a Unique attribute already set
- **AND** the account is not being reset
- **WHEN** `refreshUniqueAttributes` runs during Output
- **THEN** the attribute value SHALL remain unchanged
- **AND** the value SHALL remain in the registered set

#### Scenario: Global incremental does not retry inside the lock loop

- **GIVEN** a global incremental Unique definition
- **AND** the first rendered value is already registered
- **WHEN** `refreshUniqueAttributes` generates for one account
- **THEN** only one membership check/insert SHALL occur for that account and attribute
- **AND** no collision disambiguation `$counter` retries SHALL run

## REMOVED Requirements

### Requirement: (scenario only) Kept value raises the single attribute counter

**Reason**: Superseded by **incremental counter registry sync** and explicit preserve behavior that does not seed from kept values.

**Migration**: Operators rely on persisted `fusionState` plus registry sync before Output; manual `fusionState` repair remains available for damaged tenants.