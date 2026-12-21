# source-service Spec

## Purpose

The source service (`src/services/sourceService/`) is the connector's read/write adapter for managed sources. It wraps the SailPoint API client's `AccountV2025` resource, provides jmespath-based account filtering, manages the source-specific reverse-correlation error vocabulary, and exposes the per-source type definitions. This spec defines the contract for how the connector resolves accounts from a source, applies the configured filters, and surfaces source-specific failure modes.

## Requirements

### Requirement: The source service MUST resolve accounts using the source's configured filters

The source service MUST resolve accounts from a managed source by applying configured filter expressions at fetch time. **Accounts API filter** (`accountFilter`) SHALL be composed into the ISC `listAccounts` `filters` query (server-side). **Accounts JMESPath filter** (`accountJmespathFilter`) SHALL be applied client-side to each fetched account page before accounts are registered on FusionRun. Source-specific reverse-correlation errors MUST be surfaced using the dedicated error vocabulary in `sourceReverseCorrelationErrors.ts` so the rest of the connector can distinguish them from generic upstream failures.

#### Scenario: A jmespath filter narrows the resolved account set

- **REMOVED** — superseded by **Accounts API filter narrows the resolved account set** and **Accounts JMESPath filter narrows each fetched page**. Prior scenario mislabeled ISC search syntax (`attributes.active eq true`) as JMESPath.

#### Scenario: Accounts API filter narrows the resolved account set

- **GIVEN** a managed source with Accounts API filter `attributes.active eq true`
- **WHEN** the source service fetches accounts for the source via `listAccounts`
- **THEN** the composed `filters` parameter SHALL include the configured filter clause
- **AND** only accounts returned by the ISC Accounts API for that query SHALL be registered on FusionRun
- **AND** accounts excluded by the server-side filter SHALL NOT be surfaced to the operations layer

#### Scenario: Accounts JMESPath filter narrows each fetched page

- **GIVEN** a managed source with Accounts JMESPath filter that selects a subset of accounts from a page
- **WHEN** the source service processes a page of accounts returned by the ISC Accounts API
- **THEN** only accounts retained by the JMESPath expression SHALL be registered on FusionRun
- **AND** accounts removed by the JMESPath filter SHALL NOT be surfaced to the operations layer

#### Scenario: A reverse-correlation failure surfaces a typed error

- **GIVEN** the source service cannot reverse-correlate a result to an account
- **WHEN** the operation handles the failure
- **THEN** the error is one of the typed entries from `sourceReverseCorrelationErrors.ts`
- **AND** the error is distinguishable from generic upstream `ConnectorError`s

### Requirement: SourceService maintains discovery-session source metadata indexes

SourceService SHALL maintain discovery-session source metadata in `_allSources` (ordered full list) and `sourcesById` (Map keyed by ISC source id). Both structures SHALL be populated atomically when `fetchAllSources` completes, using the same `SourceInfo` object references written to `run.sourcesByName`. SourceService SHALL use `sourcesById` for id-keyed account fetch, aggregation, and rebuild paths. SourceService SHALL expose name-keyed lookups to callers via `getSourceByName`, which reads from `run.sourcesByName`.

SourceService `_allSources` and `sourcesById` are discovery-session caches on SourceService and are not part of `RunStateSnapshot`. They are out of scope for the FusionRun cross-service inventory contract except that they MUST be populated in the same discovery pass as `run.sourcesByName`.

#### Scenario: Discovery populates all indexes atomically

- **WHEN** `SourceService.fetchAllSources` completes successfully
- **THEN** `_allSources` SHALL contain every resolved configured source plus the fusion source when found
- **AND** `sourcesById` SHALL contain an entry for each resolved source id
- **AND** `run.sourcesByName` SHALL contain an entry for each resolved source name
- **AND** each index SHALL reference the same `SourceInfo` objects for a given source

#### Scenario: getSourceById reads discovery id index

- **WHEN** a caller invokes `SourceService.getSourceById(id)`
- **THEN** SourceService SHALL return the entry from `sourcesById`
- **AND** it SHALL NOT require a lookup in `run.sourcesByName`

#### Scenario: getSourceByName reads FusionRun name index

- **WHEN** a caller invokes `SourceService.getSourceByName(name)`
- **THEN** SourceService SHALL return the entry from `run.sourcesByName`
- **AND** it SHALL NOT read from `sourcesById`

#### Scenario: getSourceConfig falls back to static connector config

- **GIVEN** a source name is not present in `run.sourcesByName` (for example the fusion source after reviewer initialization)
- **WHEN** `SourceService.getSourceConfig(sourceName)` is called
- **THEN** SourceService SHALL fall back to the static connector `sources` configuration when the name map entry is absent
- **AND** it SHALL return the configured `SourceConfig` when defined

### Requirement: SourceService writes account data to FusionRun

SourceService SHALL write all **managed account** inventory data to FusionRun rather than maintaining service-local account copies. SourceService SHALL NOT hold its own `managedAccountsAllById` or `managedAccountsByIdentityId` fields. Each fetched managed account SHALL be registered via `run.setManagedAccount`, which SHALL populate both the work queue and the lightweight inventory.

Source metadata follows a separate contract: SourceService SHALL register discovered sources on `run.sourcesByName` at discovery time and MAY maintain discovery-session indexes (`_allSources`, `sourcesById`) as documented in the source metadata indexing requirement. Account inventory and source metadata indexing are distinct concerns.

#### Scenario: Fetching managed accounts writes to FusionRun

- **WHEN** SourceService.fetchManagedAccounts is called for a managed source
- **THEN** each fetched account SHALL be written via `run.setManagedAccount(key, account)`
- **AND** `run.managedAccountInventory` SHALL contain metadata for every loaded key
- **AND** there SHALL be no service-local managedAccountsAllById field on SourceService
- **AND** SourceService SHALL NOT call a separate snapshot-map setter after `setManagedAccount`

#### Scenario: SourceService has no dead inventory fields

- **WHEN** code review inspects SourceService's class body
- **THEN** there SHALL be no `managedAccountsByIdentityId` or `managedAccountsAllById` fields declared on SourceService
- **AND** any reference to `this.managedAccountsByIdentityId` SHALL be replaced with `run.managedAccountsByIdentityId`

#### Scenario: resolveIscAccountIdForManagedKey uses inventory accessors

- **WHEN** SourceService.resolveIscAccountIdForManagedKey is called for a managed account key
- **THEN** it SHALL prefer the work queue entry when present
- **AND** it SHALL fall back to `run.getManagedAccountInfo(key)?.id` when the key is not in the work queue
- **AND** it SHALL NOT read from `managedAccountsAllById`

#### Scenario: Source discovery writes name map to FusionRun

- **WHEN** SourceService.fetchAllSources completes
- **THEN** each resolved source SHALL be registered on `run.sourcesByName`
- **AND** SourceService SHALL populate `sourcesById` in the same discovery pass
- **AND** managed account fetch SHALL not populate any service-local full-account snapshot map

### Requirement: Managed-account parallel fetch SHALL report page-level progress to the operation heartbeat

When fetching managed accounts via parallel offset pagination, `SourceService` SHALL update the Fetch `managed-accounts` population counter after each page is registered (`setManagedAccount`), using the aggregate registered count across all in-flight managed sources when multiple sources fetch concurrently. It SHALL NOT write managed-account progress through the shared `setProgress` unit `fetched` during Fetch.

#### Scenario: Aggregate fetch progress advances on each page completion

- **GIVEN** `fetchManagedAccounts` loading two sources concurrently via parallel pagination
- **WHEN** any managed-source page is registered
- **THEN** the `managed-accounts` Fetch population counter SHALL be updated with an aggregate registered count
- **AND** the total SHALL reflect known `X-Total-Count` sums when all active sources have known totals

#### Scenario: Single large source shows incremental heartbeat progress

- **GIVEN** a managed source with more than 1000 accounts fetched via parallel pagination
- **AND** heartbeat interval 10 seconds
- **WHEN** Fetch phase runs long enough for multiple STATUS ticks
- **THEN** STATUS `managed-accounts` `done` SHALL increase on more than one tick before the source completes
- **AND** increases SHALL correspond to page registrations rather than only multi-thousand-account batch jumps

### Requirement: Fusion-account Fetch SHALL ingest pages without blocking the event loop

`SourceService.fetchFusionAccounts` SHALL register each generator page into `fusionAccountsByNativeIdentity` as pages arrive. It SHALL NOT concatenate all pages into an intermediate array and then construct the map in one synchronous pass. After each page, the service SHALL yield to the event loop. The map SHALL replace any previous fetch result for the run (same assign-once semantics as today).

#### Scenario: Fusion accounts are registered per page

- **GIVEN** the fusion source returns multiple account pages from the accounts generator
- **WHEN** `fetchFusionAccounts` runs
- **THEN** each page's accounts SHALL be written to `fusionAccountsByNativeIdentity` before the next page is required
- **AND** the event loop SHALL be yielded after each page

#### Scenario: Fusion-account map replaces the previous result

- **GIVEN** `fusionAccountsByNativeIdentity` already contains accounts from an earlier fetch
- **WHEN** `fetchFusionAccounts` starts
- **THEN** the map SHALL be replaced so completed Fetch reflects only the current generator results

### Requirement: Fusion-account Fetch SHALL report ingested progress on the STATUS line

During fusion-account bulk ingest, `SourceService` SHALL update the Fetch `fusion-accounts` population counter as accounts are registered into `fusionAccountsByNativeIdentity`. When the ingest total is known and greater than zero, the service SHALL emit one DETAIL line with `action=ingesting fusion-accounts` and `count=` before ingest work. Empty fusion-account Fetch SHALL NOT set a `fusion-accounts` counter. Managed-account Fetch SHALL update `managed-accounts` only and SHALL NOT write `fusion-accounts`. Fusion-account Fetch SHALL NOT call `setProgress` with unit `ingested` or `fetched` as the Fetch pipeline slot.

#### Scenario: STATUS shows ingested progress during fusion-account map fill

- **GIVEN** fusion-account Fetch is registering 5000 fusion accounts
- **AND** the operation heartbeat is active
- **WHEN** ingest is in progress
- **THEN** the `fusion-accounts` Fetch population counter SHALL be updated
- **AND** a subsequent STATUS line SHALL include `fusion-accounts=` with that census
- **AND** the line SHALL NOT use `progress=` with unit `ingested` for that work

#### Scenario: Managed-account Fetch progress unit stays fetched

- **GIVEN** managed-account parallel fetch is paging a large source
- **WHEN** a page completes and accounts are registered via `setManagedAccount`
- **THEN** the `managed-accounts` Fetch population counter SHALL be updated
- **AND** the service SHALL NOT report those page registrations as `fusion-accounts`

### Requirement: Orphan processing mode defaults to Assignment

An Orphan accounts source SHALL have an Orphan processing mode of Assignment mode or Ownership mode. When `orphanProcessingMode` is omitted, the source SHALL be Assignment mode. Authoritative and Records sources SHALL NOT gain this setting. The connector configuration SHALL present Assignment and Ownership as radio options only when Source type is Orphan accounts, with Assignment as the default.

#### Scenario: Omitted processing mode is Assignment

- **GIVEN** an Orphan accounts source with no `orphanProcessingMode` value
- **WHEN** the connector reads that source's configuration
- **THEN** the source SHALL be in Assignment mode

#### Scenario: Ownership is selected explicitly

- **GIVEN** an Orphan accounts source with `orphanProcessingMode` `ownership`
- **WHEN** the connector reads that source's configuration
- **THEN** the source SHALL be in Ownership mode

### Requirement: Ownership mode fetches only unowned machine accounts

For an Ownership-mode source, the connector SHALL register a fetched managed source account only when it is a machine account and it has no established owner identity. The connector SHALL register those accounts whether or not they are already correlated. A non-machine account, and a machine account with an established owner identity, SHALL NOT be registered, SHALL NOT be scored, SHALL NOT be correlated, and SHALL NOT be disabled. Those skipped accounts SHALL NOT count toward the source's aggregation batch size.

#### Scenario: Unowned machine account is registered even when correlated

- **GIVEN** an Ownership-mode source
- **AND** a machine account on that source with no established owner identity
- **AND** the account is already correlated to an identity
- **WHEN** the connector fetches accounts for that source
- **THEN** the account SHALL be registered for processing

#### Scenario: Unowned uncorrelated machine account is registered

- **GIVEN** an Ownership-mode source
- **AND** a machine account on that source with no established owner identity
- **AND** the account is uncorrelated
- **WHEN** the connector fetches accounts for that source
- **THEN** the account SHALL be registered for processing

#### Scenario: Machine account with an established owner identity is skipped

- **GIVEN** an Ownership-mode source
- **AND** a machine account whose `ownerIdentity.id` is a non-empty string
- **WHEN** the connector fetches accounts for that source
- **THEN** the account SHALL NOT be registered for processing
- **AND** the account SHALL NOT be disabled

#### Scenario: Non-machine account on an Ownership source is skipped

- **GIVEN** an Ownership-mode source
- **AND** a managed source account with `isMachine` not true
- **WHEN** the connector fetches accounts for that source
- **THEN** the account SHALL NOT be registered for processing
- **AND** the account SHALL NOT be disabled

### Requirement: Assignment mode still discards machine accounts

Assignment-mode Orphan sources, Authoritative sources, and Records sources SHALL discard machine accounts after fetch. Those accounts SHALL NOT be registered for processing.

#### Scenario: Assignment-mode Orphan source discards a machine account

- **GIVEN** an Orphan accounts source in Assignment mode
- **AND** a machine account on that source
- **WHEN** the connector fetches accounts for that source
- **THEN** the machine account SHALL NOT be registered for processing

#### Scenario: Authoritative source discards a machine account

- **GIVEN** an Authoritative source
- **AND** a machine account on that source
- **WHEN** the connector fetches accounts for that source
- **THEN** the machine account SHALL NOT be registered for processing

### Requirement: Managed source account attribute pruning at Bulk ingest

The source service SHALL prune each managed source account's `attributes` to the **referenced attribute set** during Bulk ingest, before work-queue registration. Pruning is enforced (no configuration surface disables it), runs after all fetch filters and the machine-account discard, and applies to managed source accounts only — never raw Fusion accounts. Even when every attribute key on a fetched account belongs to the referenced attribute set, pruning SHALL rebuild the `attributes` bag through the shared hidden-class shape factory and intern short string values so raw HTTP response objects are released immediately. Bulk ingest envelope slimming for non-internal managed sources SHALL omit `identityId` and `identity` when `account.uncorrelated === true` and SHALL omit `modified` when the source's type is `Record`. The work queue, claimed account retention, and source snapshot materialization SHALL carry only the pruned and slimmed body.

#### Scenario: Referenced attribute set initialized per pipeline

- **WHEN** the account-list or Fusion report pipeline completes Setup
- **THEN** the referenced attribute set SHALL be initialized and managed source account pruning SHALL apply at Bulk ingest
- **AND** single-account operations SHALL NOT initialize the set

#### Scenario: Referenced attribute set composition

- **WHEN** the referenced attribute set is computed for a run
- **THEN** it SHALL be the union of every Fusion schema attribute name, every `attributeMaps[].existingAttributes` entry, every attribute name textually referenced in Normal/Unique definition and form Velocity templates (dot, bracket, and quoted styles), and every match rule attribute name

#### Scenario: Unreferenced attributes dropped at ingest

- **GIVEN** a managed source account whose `attributes` contain 50 keys
- **AND** 8 of those keys are in the referenced attribute set
- **WHEN** the account is ingested during Fetch
- **THEN** the work queue SHALL hold only the 8 referenced attributes plus system fields
- **AND** claimed account retention and source snapshot materialization for that account SHALL expose only the pruned attributes

#### Scenario: Attribute bag is rebuilt and interned even when all keys are referenced

- **GIVEN** a managed source account whose `attributes` keys are all present in the referenced attribute set
- **WHEN** `pruneManagedAccountAttributes` processes the account
- **THEN** `account.attributes` SHALL be replaced with a new object built from the shared shape factory with interned short string values
- **AND** `account.attributes` SHALL NOT retain the original raw `attributes` object reference

#### Scenario: Bulk ingest omits shadow identity fields on uncorrelated accounts and modified on Record sources

- **GIVEN** an API-fetched managed source account with `uncorrelated: true`, `identityId: "shadow-id"`, `identity: { name: "Shadow" }`, and `modified: "2026-01-01T00:00:00.000Z"`
- **WHEN** the account is registered during Bulk ingest with the referenced attribute set active
- **THEN** the stored work-queue account SHALL omit `identityId` and `identity`
- **AND** when the source is configured with `SourceType.Record`, the stored work-queue account SHALL also omit `modified`

#### Scenario: Unmapped schema-named attribute kept

- **GIVEN** a managed source account attribute named `email`
- **AND** `email` is a Fusion schema attribute with no explicit attribute mapping row
- **WHEN** the referenced attribute set is computed
- **THEN** `email` SHALL be in the set so implicit Map merge parity is preserved

#### Scenario: Template-referenced attribute kept

- **GIVEN** a Normal definition whose Velocity template reads `$sources.get('AD')[0].department`
- **AND** `department` has no attribute mapping row and is not a Fusion schema attribute
- **WHEN** the referenced attribute set is computed
- **THEN** `department` SHALL be in the set

#### Scenario: Bracket and quoted template references kept

- **GIVEN** a Unique definition whose Velocity template reads `$accounts[0]['custom-attr']` and `$account.employeeNumber`
- **WHEN** the referenced attribute set is computed
- **THEN** `custom-attr` and `employeeNumber` SHALL be in the set

#### Scenario: Filters evaluate before pruning

- **GIVEN** a managed source with an Accounts JMESPath filter that references an attribute outside the referenced attribute set
- **WHEN** accounts are fetched
- **THEN** the filter SHALL still include or exclude accounts exactly as before pruning was introduced

#### Scenario: Machine account discard precedes pruning

- **GIVEN** a managed machine account (`isMachine=true`) on a source that discards machine accounts
- **WHEN** the account is fetched
- **THEN** it SHALL be discarded before pruning work is spent on it

#### Scenario: Record mode captures raw pages and prunes at registration

- **GIVEN** recording mode `record`
- **WHEN** managed source accounts are fetched
- **THEN** the recorded API capture SHALL contain the raw unpruned pages
- **AND** the registered work-queue bodies SHALL be pruned exactly as in a live run

#### Scenario: Single-account operations ingest unpruned bodies

- **GIVEN** a single-account operation (for example account-read) that never initializes the referenced attribute set
- **WHEN** a managed source account is fetched for that operation
- **THEN** the account body SHALL be registered unpruned, matching pre-change behavior

### Requirement: Source service SHALL resolve configured Internal Record sources from the customizer package

SourceService SHALL resolve an Internal Record source from the customizer package ONLY when Source Settings contains an enabled source with `sourceType` set to `record` and `internal` toggled on whose `name` matches an entry in the packaged Internal Record configuration. SourceService SHALL NOT look up that source in Identity Security Cloud and SHALL NOT require an Identity Security Cloud source ID for it. Packaged Internal Record configuration entries without a matching enabled `Record` source with `internal` toggled on SHALL be ignored and SHALL NOT be accounted for. When an enabled `Record` source with `internal` toggled on has no customizer package directory, no matching `sourceName` in the packaged Internal Record configuration, or no matching file in the packaged manifest, setup SHALL fail before Fetch and name that source or file — except during `accountDiscoverSchema` when no customizer package directory is attached (because `@sailpoint/connector-sdk` provides no `beforeStdAccountDiscoverSchema` hook), in which case unattached Internal Record sources SHALL be skipped so schema discovery succeeds for ISC managed sources. Configured sources with `internal` off or omitted SHALL keep Identity Security Cloud discovery and fetch behavior unchanged.

#### Scenario: Packaged configuration becomes an Internal Record source

- **GIVEN** Source Settings contains an enabled source named `Sample Records` with `sourceType` `record` and `internal` `true`
- **AND** the attached customizer contains a saved entry for `Sample Records.csv` named `Sample Records` in its Internal Record configuration and manifest
- **WHEN** source discovery completes
- **THEN** `Sample Records` SHALL be resolved with `Record` type and internal provenance
- **AND** SourceService SHALL NOT look up `Sample Records` in Identity Security Cloud or call Identity Security Cloud account listing for it

#### Scenario: Unconfigured or disabled packaged dump is ignored

- **GIVEN** the attached customizer contains a saved entry for `Sample Records.csv` named `Sample Records`
- **AND** Source Settings either has no source named `Sample Records`, has `Sample Records` disabled, or has `internal` `false`
- **WHEN** source discovery completes
- **THEN** `Sample Records` SHALL NOT be accounted for as an Internal Record source
- **AND** its accounts SHALL NOT be loaded or registered

#### Scenario: Configured internal Record source missing from customizer package fails setup

- **GIVEN** Source Settings contains an enabled source named `Sample Records` with `sourceType` `record` and `internal` `true`
- **AND** either no customizer Internal Record directory is present or the packaged Internal Record configuration has no entry named `Sample Records`
- **WHEN** setup validates sources
- **THEN** setup SHALL fail before Fetch
- **AND** the error SHALL name `Sample Records`

#### Scenario: Packaged file is absent from the manifest

- **GIVEN** Source Settings contains an enabled source named `Sample Records` with `sourceType` `record` and `internal` `true`
- **AND** the packaged Internal Record configuration names `Sample Records.csv` for `Sample Records`
- **AND** the attached manifest does not contain that file
- **WHEN** setup validates sources
- **THEN** setup SHALL fail before Fetch
- **AND** the error SHALL name `Sample Records.csv`

### Requirement: Internal Record sources SHALL use existing Record-source processing controls

Internal Record sources SHALL honor `includeRecordAccountsForMatching` and other Record-source settings configured on the matching source entry in Source Settings. When `includeRecordAccountsForMatching` is enabled (or omitted, defaulting to true), they SHALL enter Map, Define, and Match processing. When it is disabled, they SHALL use selective Map and unique-attribute registration without Match scoring. In either case they SHALL NOT create a Fusion account solely because they are unmatched.

#### Scenario: Source Settings Match flag scores the record

- **GIVEN** an enabled Internal Record source in Source Settings with `includeRecordAccountsForMatching` enabled (or omitted)
- **WHEN** its record is processed
- **THEN** it SHALL follow the existing Record source Match path
- **AND** an unmatched record SHALL NOT create a Fusion account

#### Scenario: Source Settings Match flag skips scoring

- **GIVEN** an enabled Internal Record source in Source Settings with `includeRecordAccountsForMatching` disabled
- **WHEN** its record is processed
- **THEN** it SHALL register mapped unique attributes without Match scoring
- **AND** it SHALL be released from the work queue after registration

### Requirement: Internal Record sources SHALL apply the saved Accounts JMESPath filter

SourceService SHALL apply the Accounts JMESPath filter saved for an Internal Record source while streaming its accounts. An empty filter SHALL accept every account. An invalid expression SHALL fail packaging, before a zip is produced.

#### Scenario: Saved filter drops non-matching rows
- **GIVEN** an Internal Record source whose saved filter keeps only `department` equal to `Engineering`
- **WHEN** the connector streams that source
- **THEN** rows outside Engineering SHALL NOT be registered
- **AND** rows inside Engineering SHALL be registered

### Requirement: Internal Record source schemas SHALL come from the saved Internal Record schema

`listSourceSchemas` SHALL return the saved Internal Record schema for an Internal Record source and SHALL NOT call Identity Security Cloud `getSourceSchemas` for that source. The returned account schema SHALL use the saved Account ID field as `identityAttribute`, the saved Account Name field as `displayAttribute`, and one attribute per saved schema field. A field saved as multi-valued SHALL be marked multi.

#### Scenario: Internal Record schema is served without an API call
- **GIVEN** an Internal Record source whose saved schema includes single-valued `department` and multi-valued `AFFILS`
- **WHEN** `listSourceSchemas` is called with that source id
- **THEN** the account schema SHALL list `department` as single-valued and `AFFILS` as multi-valued
- **AND** its identity attribute SHALL be the saved Account ID field
- **AND** its display attribute SHALL be the saved Account Name field
- **AND** SourceService SHALL NOT call Identity Security Cloud for that source's schema

### Requirement: Managed source account fetch SHALL conditionally sort accounts by created time when batch aggregation is configured

When fetching accounts from a managed source via ISC `listAccounts`, `SourceService` SHALL determine `sorters` based on whether the source has `accountLimit` configured:
- When `accountLimit` is defined (batch mode): `sorters = 'created,id'`.
- When `accountLimit` is undefined or not finite (full aggregation mode): `sorters = 'id'`.

#### Scenario: Accounts generator requests created,id sort order when accountLimit is configured
- **GIVEN** a managed source with an `accountLimit` configured
- **WHEN** `fetchAccountsBySourceIdGenerator` is called
- **THEN** the request parameters passed to `AccountsApiListAccountsRequest` SHALL specify `sorters = 'created,id'`

#### Scenario: Accounts generator requests id sort order when accountLimit is not configured
- **GIVEN** a managed source without an `accountLimit` configured
- **WHEN** `fetchAccountsBySourceIdGenerator` is called
- **THEN** the request parameters passed to `AccountsApiListAccountsRequest` SHALL specify `sorters = 'id'`

#### Scenario: Non-generator account fetch requests created,id sort order when accountLimit is configured
- **GIVEN** a managed source with an `accountLimit` configured
- **WHEN** `fetchAccountsBySourceId` is called
- **THEN** the request parameters passed to `AccountsApiListAccountsRequest` SHALL specify `sorters = 'created,id'`

#### Scenario: Non-generator account fetch requests id sort order when accountLimit is not configured
- **GIVEN** a managed source without an `accountLimit` configured
- **WHEN** `fetchAccountsBySourceId` is called
- **THEN** the request parameters passed to `AccountsApiListAccountsRequest` SHALL specify `sorters = 'id'`

### Requirement: Batch aggregation cumulative count SHALL be monotonically non-decreasing

When a managed source has an `accountLimit` configured, `batchCumulativeCount` for that source SHALL be updated monotonically after fetch completion such that it never decreases below its previously persisted value.

#### Scenario: Run collects fewer accounts than previously recorded high-water mark
- **GIVEN** a managed source with an `accountLimit` and an existing `batchCumulativeCount` of 100
- **WHEN** an aggregation run completes collecting only 80 accounts due to an upstream change or transient omission
- **THEN** `batchCumulativeCount` for that source SHALL remain 100
- **AND** the effective limit on the subsequent run SHALL be at least 100 plus `accountLimit`

#### Scenario: Run collects more accounts than previously recorded high-water mark
- **GIVEN** a managed source with an `accountLimit` and an existing `batchCumulativeCount` of 100
- **WHEN** an aggregation run completes collecting 150 accounts
- **THEN** `batchCumulativeCount` for that source SHALL be updated to 150

### Requirement: Batch aggregation SHALL persist creation watermark timestamp

When an aggregation run completes for a source with `accountLimit`, the connector SHALL record the latest account creation timestamp (`created`) observed in that run's collected accounts.

#### Scenario: Creation watermark timestamp is persisted
- **GIVEN** a managed source with `accountLimit` that successfully collects accounts
- **WHEN** the batch cumulative state is saved during the Output phase
- **THEN** `batchWatermarkTimestamp` for that source SHALL store the ISO creation timestamp of the newest collected account

### Requirement: SourceService fusionAccountsByNativeIdentity SHALL use compressed in-memory block storage

`SourceService.fetchFusionAccounts()` SHALL store fetched Fusion accounts in `fusionAccountsByNativeIdentity` backed by `CompressedBlockMap<Account>` so large Fusion account populations are compressed in memory during `Fetch` and `Refresh` while preserving the `Map<string, Account>` contract (`get`, `has`, `delete`, `values`, `size`, `clear`). Calling `clearFusionAccounts()` SHALL release all compressed blocks and LRU caches immediately.

#### Scenario: Fetched Fusion accounts are stored in compressed blocks and released on clear
- **GIVEN** `SourceService.fetchFusionAccounts()` ingests Fusion accounts beyond the in-heap threshold
- **WHEN** `Refresh` iterates `fusionAccountValues()` and looks up accounts by `nativeIdentity`
- **THEN** all fetched Fusion accounts SHALL be returned with intact attributes and metadata
- **AND** calling `clearFusionAccounts()` SHALL reset `fusionAccountCount` to `0` and release all compressed blocks
