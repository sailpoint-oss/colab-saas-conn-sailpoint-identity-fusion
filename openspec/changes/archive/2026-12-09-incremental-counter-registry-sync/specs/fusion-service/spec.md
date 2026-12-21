# Delta for fusion-service

## ADDED Requirements

### Requirement: Account-list aggregation synchronizes incremental counters before Output JIT unique generation

During a persistent or dry-run account-list aggregation, FusionService SHALL invoke DefinitionService incremental counter registry sync after Process-phase registration has populated unique registries and before Output streams accounts with Just-In-Time unique attribute refresh. Sync SHALL run once per aggregation, not per Output batch.

#### Scenario: Sync runs between Process and Output

- **GIVEN** an account-list aggregation that completed `record-unique-registration` and managed-account processing
- **WHEN** the Output phase is about to call `forEachISCAccount` with unique refresh enabled
- **THEN** incremental counter registry sync SHALL have run for all single-attribute incremental Unique definitions
- **AND** the first account in Output that needs a new incremental value SHALL see the raised counter floor

#### Scenario: Single-account operations may sync a smaller registry

- **GIVEN** an account read or account enable path that initializes counters and registers Fusion accounts before `refreshUniqueAttributes`
- **WHEN** unique attributes are refreshed for one account
- **THEN** incremental counter registry sync MAY run with only the registered values available on that path
- **AND** behavior SHALL match DefinitionService requirements for the registered set present

## MODIFIED Requirements

### Requirement: Unique attributes SHALL be generated Just-In-Time during output streaming

The system SHALL NOT eagerly filter and output Fusion accounts prior to the final output phase to bypass memory constraints. Instead, the system SHALL stream all Fusion accounts uniformly during the final output phase via `FusionService.forEachISCAccount`, evaluating and generating unique attributes Just-In-Time immediately prior to serialization. Incremental counter registry sync SHALL complete before this streaming pass on account-list aggregations. Bulk listing helpers such as `listISCAccounts` SHALL NOT be used on the account-list output path.

#### Scenario: JIT Unique Attribute Generation prevents memory accumulation

- **WHEN** the aggregation output phase iterates through Fusion accounts
- **AND** a Fusion account requires unique attribute generation
- **THEN** the system SHALL generate the unique attributes exactly before serializing the account
- **AND** the system SHALL immediately remove the serialized account from memory

#### Scenario: Single account reads preserve unique attribute state

- **WHEN** a single Fusion account is processed outside of an aggregation context (e.g. account read)
- **THEN** the JIT output hook SHALL NOT advance unique attribute counters inappropriately

#### Scenario: Dry-run accountList simulates counters in-memory for output

- **WHEN** the account-list operation runs in dry-run mode and output streaming refreshes unique attributes
- **THEN** incremental counters MAY advance in-memory to produce projected unique values in streamed accounts
- **AND** counter persistence to the ISC tenant SHALL NOT occur (persistent output tail skipped in dry-run)