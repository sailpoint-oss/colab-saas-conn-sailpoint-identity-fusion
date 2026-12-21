# definition-service Spec

## Purpose

The define service (`src/services/definitionService/`) evaluates Apache Velocity templates for Normal attribute definitions and generates persistent unique attribute values. It operates as a stateless service that receives FusionRun for accessing shared state.

## Requirements

### Requirement: DefinitionService evaluates Velocity templates for normal attributes

DefinitionService SHALL evaluate Apache Velocity templates for Normal attribute definitions, rendering values from the Velocity context built from the FusionAccount's attribute bag, managed account snapshots, identity data, and helper objects. When evaluation produces a non-nullish value, it SHALL write that value to `fusionAccount.attributes`. When evaluation produces a nullish value or fails, it SHALL clear the attribute per the clearing requirement unless a core-schema safe default applies.

#### Scenario: Normal attribute rendered from Velocity expression
- **WHEN** DefinitionService.refreshNormalAttributes is called with a FusionAccount
- **THEN** each Normal attribute definition's expression SHALL be evaluated against the Velocity context
- **AND** when the rendered value is non-nullish, it SHALL be written to `fusionAccount.attributes[definition.name]`

#### Scenario: Non-nullish rendered value overwrites existing value
- **GIVEN** an existing Fusion account with attribute `fullName` set to `"Jane Doe"`
- **AND** a Normal definition for `fullName` that evaluates to `"Jane Smith"`
- **WHEN** `refreshNormalAttributes` processes the definition
- **THEN** `fullName` MUST equal `"Jane Smith"`

---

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

### Requirement: DefinitionService manages unique value registries

DefinitionService SHALL maintain per-attribute sets of registered unique values to prevent collisions. It SHALL provide register and unregister operations for lifecycle management. A candidate SHALL be unique when it is absent from the registered set for that attribute. DefinitionService SHALL NOT consult a pre-compiled customizer value index.

#### Scenario: Unique values registered after generation
- **WHEN** a unique attribute value is successfully generated
- **THEN** the value SHALL be added to the registered set for that attribute

#### Scenario: Unique values unregistered on account removal
- **WHEN** unregisterUniqueAttributes is called for a FusionAccount
- **THEN** all unique values owned by that account SHALL be removed from registered sets

#### Scenario: Candidate value rejected when matching customizer-provided unique value
- **REMOVED** — superseded by **Candidate collides with a registered Internal Record value**. Unique checks use the registered-value set. There is no Customizer Value Store.

#### Scenario: Candidate collides with a registered Internal Record value
- **GIVEN** record registration has stored `jdoe` for attribute `sAMAccountName`
- **WHEN** DefinitionService evaluates whether candidate `jdoe` is unique for `sAMAccountName`
- **THEN** it SHALL report the candidate as not unique

### Requirement: DefinitionService applies output transforms in canonical order

DefinitionService SHALL apply the transform pipeline (trim → case → spaces → normalize → counter-aware maxLength) to Velocity-rendered values in exact order.

#### Scenario: All transforms applied in order
- **WHEN** a raw value "  HELLO WORLD  " is processed with trim, lower, spaces, maxLength:11
- **THEN** trim produces "HELLO WORLD"
- **AND** case produces "hello world"
- **AND** spaces produces "helloworld"
- **AND** maxLength leaves "helloworld" unchanged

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

### Requirement: DefinitionService manages counter state

DefinitionService SHALL persist counter state across operation runs via StateWrapper, using LockService for thread-safe increments in parallel processing. An incremental definition with counterPerBase off SHALL persist one number for the attribute. An incremental definition with counterPerBase on SHALL persist one number per base value, keyed by the readable base value. Increments for different base values SHALL NOT block each other. When the saved value for an attribute is a number while per-base counting is on, or a map of base values while per-base counting is off, DefinitionService SHALL fail the operation during counter initialization. The error SHALL name the attribute and SHALL tell the admin to switch **Per base value counter?** back or reset Fusion state.

#### Scenario: Persistent counter increments safely
- **WHEN** two concurrent operations increment the same counter
- **THEN** each SHALL receive a unique increment value
- **AND** no values SHALL be skipped or duplicated

#### Scenario: Different base values do not share a lock
- **GIVEN** per-base counting is on
- **WHEN** two accounts with different base values are generated concurrently
- **THEN** each base SHALL receive the next number from its own counter

#### Scenario: A saved number is rejected when per-base counting is on
- **GIVEN** per-base counting is on
- **AND** the saved counter state for the attribute is a single number
- **WHEN** counters are initialized
- **THEN** the operation SHALL fail
- **AND** the error SHALL name the attribute
- **AND** the error SHALL tell the admin to switch **Per base value counter?** back or reset Fusion state

#### Scenario: A saved base map is rejected when per-base counting is off
- **GIVEN** per-base counting is off
- **AND** the saved counter state for the attribute is a map of base values
- **WHEN** counters are initialized
- **THEN** the operation SHALL fail
- **AND** the error SHALL name the attribute
- **AND** the error SHALL tell the admin to switch **Per base value counter?** back or reset Fusion state

### Requirement: Per base value counter is off unless the incremental counter is on

DefinitionService SHALL treat `counterPerBase` as off when the field is omitted. DefinitionService SHALL apply per-base counting only when both `useIncrementalCounter` and `counterPerBase` are true. When `useIncrementalCounter` is false, a true `counterPerBase` SHALL NOT change collision-based disambiguation and SHALL NOT persist a per-base counter.

#### Scenario: Omitted option uses one attribute counter
- **GIVEN** an incremental Unique definition that omits `counterPerBase`
- **WHEN** refreshUniqueAttributes generates a new value
- **THEN** the definition SHALL use one persistent counter for the attribute

#### Scenario: Option is ignored when the incremental counter is off
- **GIVEN** a Unique definition with `useIncrementalCounter` false and `counterPerBase` true
- **AND** the expression generates a value that is already registered
- **WHEN** refreshUniqueAttributes generates a new value
- **THEN** collision-based disambiguation SHALL run
- **AND** no per-base counter SHALL be persisted

### Requirement: Per base value counter keeps an independent sequence per base value

When per-base counting applies, DefinitionService SHALL derive one base value per generation, persist the last issued number for that base value, and start a missing base at the definition's counter start. The first issued number for a base SHALL be the counter start value. Different base values SHALL NOT share a sequence.

#### Scenario: Consecutive bases keep their own numbers
- **GIVEN** per-base counting is on and the counter start value is 1
- **AND** the expression appends `$counter` to the base value
- **WHEN** refreshUniqueAttributes generates values whose base values are `ab`, `ab`, `bb`, and `ab`
- **THEN** the generated values SHALL be `ab1`, `ab2`, `bb1`, and `ab3`

#### Scenario: A conditional may omit the counter when it is zero
- **GIVEN** per-base counting is on and the counter start value is 0
- **AND** the expression omits `$counter` when `$counter` equals 0 and prints `$counter` otherwise
- **WHEN** the first value for base `ab` is generated
- **THEN** the generated value SHALL be `ab`

#### Scenario: The next number for that base is printed
- **GIVEN** the first value for base `ab` was `ab` because the counter was 0
- **WHEN** the next value for base `ab` is generated
- **THEN** the generated value SHALL be `ab1`

#### Scenario: A kept value does not seed the per-base counter
- **GIVEN** per-base counting is on and the counter start value is 1
- **AND** `ab7` is already registered for the attribute
- **AND** no counter is saved for base `ab`
- **WHEN** a new value is generated for base `ab`
- **THEN** the generated value SHALL be `ab1`

### Requirement: Incremental expressions must reference the counter

During counter initialization, DefinitionService SHALL fail the operation when an incremental Unique definition's expression does not reference `$counter`, `${counter}`, `$!counter`, or `$!{counter}`. The operation SHALL fail before any unique value is generated. A `$UUID` reference SHALL NOT satisfy the check.

#### Scenario: Missing counter reference fails at initialization
- **GIVEN** an incremental Unique definition whose expression does not reference `$counter`
- **WHEN** counters are initialized
- **THEN** the operation SHALL fail before any unique value is generated
- **AND** the error SHALL name the attribute
- **AND** the error SHALL state that the expression does not reference `$counter`

#### Scenario: Formal and quiet counter references are accepted
- **GIVEN** an incremental Unique definition whose expression references `${counter}`, `$!counter`, or `$!{counter}`
- **WHEN** counters are initialized
- **THEN** initialization SHALL NOT fail for a missing counter reference

### Requirement: Per base value counter fails when the rendered value is already registered

When per-base counting applies, DefinitionService SHALL fail the operation if the rendered value is already in the attribute's unique registry. It SHALL NOT issue another number for that account. The error SHALL name the attribute and the rendered value, and it SHALL mention an expression that hides `$counter`, lost or reset Fusion state, a managed-source or Internal Record value, and truncation.

#### Scenario: Registered per-base value fails the operation
- **GIVEN** per-base counting is on
- **AND** the rendered value is already registered for the attribute
- **WHEN** refreshUniqueAttributes generates a value for that base
- **THEN** the operation SHALL fail
- **AND** no further counter value SHALL be tried for that account
- **AND** the error SHALL name the attribute and the rendered value
- **AND** the error SHALL mention an expression that hides `$counter`, lost or reset Fusion state, a managed-source or Internal Record value, and truncation

### Requirement: Per base value counter cuts the base to reserve counter width

When per-base counting applies, the base value SHALL be the empty-counter render after trim, case, spaces, and normalize. When a maximum length is set, that render SHALL be cut to `maxLength - digits` characters, and base values that share the cut SHALL share one counter. When no maximum length is set, the base value SHALL keep the full render and the counter MAY grow past the minimum digits.

#### Scenario: Bases that differ past the reserved width share a counter
- **GIVEN** per-base counting is on, the maximum length is 4, and the minimum digits is 1
- **AND** two empty-counter renders are `abcd` and `abce`
- **WHEN** values are generated for those renders
- **THEN** the generated values SHALL be `abc1` and `abc2`

### Requirement: Per base value counter fails when the counter does not fit

When per-base counting applies and a maximum length is set, DefinitionService SHALL fail the operation if the next number needs more characters than the minimum digits, or if the maximum length is less than or equal to the minimum digits. The error SHALL name **Minimum counter digits**.

#### Scenario: A counter wider than the reserved digits fails
- **GIVEN** per-base counting is on, a maximum length is set, and the minimum digits is 1
- **AND** the next number for the base is 10
- **WHEN** a value is generated for that base
- **THEN** the operation SHALL fail
- **AND** the error SHALL name **Minimum counter digits**
- **AND** the attempt SHALL NOT be registered

#### Scenario: A maximum length that cannot hold the counter fails at initialization
- **GIVEN** per-base counting is on
- **AND** the maximum length is less than or equal to the minimum digits
- **WHEN** counters are initialized
- **THEN** the operation SHALL fail
- **AND** the error SHALL name **Minimum counter digits**

### Requirement: DefinitionService is stateless between methods

DefinitionService SHALL receive FusionRun as a parameter for accessing shared state. Internal caches (unique registries, counter state) SHALL be thread-safe and not leak between operation runs.

#### Scenario: DefinitionService can be shared across concurrent operations
- **WHEN** two concurrent operations call DefinitionService methods with different FusionRun instances
- **THEN** there SHALL be no cross-contamination of unique registries or counter state

### Requirement: DefinitionService utilizes shared snapshot key generator

DefinitionService SHALL utilize a centrally exported shared utility (`getManagedAccountSnapshotKey`) for generating snapshot keys from account attributes to avoid logic duplication across services.

#### Scenario: Definition checks use the shared snapshot key utility
- **WHEN** DefinitionService requires a snapshot key for a managed account snapshot
- **THEN** it invokes the exported utility rather than a local implementation

### Requirement: Velocity render context uses null prototype and merged helpers

`evaluateVelocityTemplate` SHALL construct the Velocity render context as a single object with `Object.create(null)` as its prototype. The context MUST merge caller-supplied `context` properties and exported `contextHelpers` such that helper keys override context keys on collision. All exported helpers (including Normalize, Math, Datefns, JSON, AddressParse, and MD5) MUST remain accessible in template expressions after construction.

#### Scenario: Helpers accessible in template evaluation
- **GIVEN** a Velocity expression referencing `$Normalize.name($lastName)` and a context with `lastName: "Smith"`
- **WHEN** `evaluateVelocityTemplate` evaluates the expression
- **THEN** the Normalize helper SHALL be callable
- **AND** the rendered result SHALL match pre-optimization behavior

#### Scenario: MD5 helper accessible in template evaluation
- **GIVEN** a Velocity expression referencing `$MD5($value)` and a context with `value: "test"`
- **WHEN** `evaluateVelocityTemplate` evaluates the expression
- **THEN** the MD5 helper SHALL be callable
- **AND** the rendered result SHALL be a 32-character lowercase hex string

#### Scenario: Render context has null prototype
- **GIVEN** any Velocity template evaluation
- **WHEN** the render context is constructed
- **THEN** `Object.getPrototypeOf(renderContext)` SHALL be `null`
- **AND** prototype-pollution vectors such as `$constructor` MUST NOT resolve via `Object.prototype`

#### Scenario: Helper keys override context keys on collision
- **GIVEN** a context property and a contextHelper share the same key name
- **WHEN** the render context is constructed
- **THEN** the contextHelper value SHALL take precedence over the context property value

### Requirement: DefinitionService exposes UniqueRegistrationPlan

DefinitionService SHALL precompute a `UniqueRegistrationPlan` at construction from `uniqueAttributeDefinitions` and `attributeMaps`. The plan SHALL contain: (1) `uniqueNames` — all unique definition names; (2) `mapTargets` — names in both unique definitions and attribute map `newAttribute` values; (3) `passthroughNames` — unique names not in `mapTargets` (values read from source attributes after hydration when the source attribute name matches).

#### Scenario: Plan intersects maps with unique definitions

- **GIVEN** unique definitions for `employeeId` and `email`
- **AND** attribute maps targeting `employeeId` but not `email`
- **WHEN** DefinitionService builds the registration plan
- **THEN** `mapTargets` SHALL contain `employeeId` only
- **AND** `passthroughNames` SHALL contain `email`

### Requirement: DefinitionService registers unique values from record managed accounts

DefinitionService SHALL expose a method to register unique attribute values from a managed source account using the registration plan: hydrate a minimal FusionAccount, apply selective mapping for `mapTargets` only, then call `registerUniqueAttributes`. Normal attribute definitions and unique-definition Velocity evaluation SHALL NOT run on this path.

#### Scenario: Mapped unique value registered

- **GIVEN** a managed account whose source attribute maps to unique definition name `employeeId`
- **WHEN** record unique registration runs for that account
- **THEN** the mapped value SHALL be added to the unique value registry for `employeeId`

#### Scenario: Passthrough unique value registered

- **GIVEN** a managed account with source attribute `email` matching a unique definition name `email`
- **AND** `email` is not in `mapTargets`
- **WHEN** record unique registration runs
- **THEN** the source attribute value SHALL be registered for `email`

#### Scenario: Missing value skipped without error

- **GIVEN** a managed account with no value for a unique definition name
- **WHEN** record unique registration runs
- **THEN** registration SHALL skip that attribute
- **AND** processing SHALL continue for remaining unique names

### Requirement: MD5 helper computes lowercase hex digests

The Velocity context helper `MD5` SHALL be a callable function that returns the MD5 digest of the input string as a 32-character lowercase hexadecimal string. The implementation MUST use Node.js native `crypto.createHash('md5')`.

#### Scenario: Known input produces expected digest
- **GIVEN** a Velocity expression `$MD5($email)` and context `{ email: "user@example.com" }`
- **WHEN** `evaluateVelocityTemplate` evaluates the expression
- **THEN** the rendered result SHALL equal the lowercase hex MD5 digest of `"user@example.com"`

#### Scenario: Empty or invalid input returns empty string
- **GIVEN** a Velocity expression `$MD5($missing)` and context with no `missing` key or with `missing` set to null, undefined, a non-string, or whitespace-only text
- **WHEN** `evaluateVelocityTemplate` evaluates the expression
- **THEN** the rendered result SHALL be an empty string

### Requirement: Custom Velocity helpers return empty string on failure

All custom context helpers exported from `contextHelpers` (Normalize, Datefns, JSON, AddressParse, MD5) SHALL return an empty string when they cannot produce a valid result for the given input. Helpers MUST NOT return `undefined` or `null` to the Velocity renderer for failure cases, because `velocityjs` renders the literal template expression when the result is undefined.

Native globals `$Math` and `$String` are excluded — they follow JavaScript semantics and are not custom connector helpers.

#### Scenario: JSON.parse with invalid input yields no output
- **GIVEN** a Velocity expression `$JSON.parse("invalid")` or `$JSON.parse($missing)` with no `missing` key
- **WHEN** `evaluateVelocityTemplate` evaluates the expression
- **THEN** the rendered result SHALL be an empty string
- **AND** `evaluateVelocityTemplate` SHALL return `undefined`

#### Scenario: AddressParse city lookup with missing input yields no output
- **GIVEN** a Velocity expression `$AddressParse.getCityState($city)` and context with no `city` key or with `city` set to null
- **WHEN** `evaluateVelocityTemplate` evaluates the expression
- **THEN** the rendered result SHALL be an empty string
- **AND** `evaluateVelocityTemplate` SHALL return `undefined`

#### Scenario: AddressParse.parse with unparseable input yields no output
- **GIVEN** a Velocity expression `$AddressParse.parse($address)` and context with no `address` key or with an unparseable address
- **WHEN** `evaluateVelocityTemplate` evaluates the expression
- **THEN** the rendered result SHALL be an empty string
- **AND** `evaluateVelocityTemplate` SHALL return `undefined`

#### Scenario: Nested Datefns chain with missing input yields no output
- **GIVEN** a Velocity expression `$Datefns.format($Datefns.parse($INACTIVE_DATE, "yyyy-MM-dd"))` and context with no `INACTIVE_DATE` key or with `INACTIVE_DATE` set to null
- **WHEN** `evaluateVelocityTemplate` evaluates the expression
- **THEN** the rendered result SHALL be an empty string
- **AND** `evaluateVelocityTemplate` SHALL return `undefined`

#### Scenario: Successful helper calls unchanged
- **GIVEN** a Velocity expression with valid inputs for any custom helper
- **WHEN** `evaluateVelocityTemplate` evaluates the expression
- **THEN** the rendered result SHALL match pre-change behavior for that helper

### Requirement: Shared Velocity helper fallback utility

The definition service SHALL provide a shared `withVelocityHelperFallback` wrapper used by all custom context helper exports that can fail. The wrapper SHALL log debug messages when the inner function returns `undefined` or `null`, log errors on thrown exceptions, and return an empty string in both cases.

#### Scenario: Wrapper converts undefined to empty string
- **GIVEN** a helper function that returns `undefined` for invalid input
- **WHEN** the function is exported through `withVelocityHelperFallback`
- **THEN** the wrapped export SHALL return an empty string for that input

#### Scenario: Wrapper converts null to empty string
- **GIVEN** a helper function that returns `null` for invalid input
- **WHEN** the function is exported through `withVelocityHelperFallback`
- **THEN** the wrapped export SHALL return an empty string for that input

---

### Requirement: DefinitionService clears normal attributes on falsy or failed evaluation

When `DefinitionService` evaluates a Normal attribute definition and the template produces no value or evaluation fails, it MUST remove the attribute from the Fusion account unless a core-schema safe default applies.

#### Scenario: Falsy template output clears previously stored value
- **GIVEN** an existing Fusion account with attribute `formattedDate` set to `"2024-01-15"`
- **AND** a Normal definition for `formattedDate` whose expression evaluates to empty output (undefined/null after template pipeline)
- **WHEN** `refreshNormalAttributes` processes the definition
- **THEN** `formattedDate` MUST be removed from `fusionAccount.attributes`
- **AND** `formattedDate` MUST be removed from the Velocity evaluation context

#### Scenario: Template evaluation error clears previously stored value
- **GIVEN** an existing Fusion account with attribute `department` set to `"Engineering"`
- **AND** a Normal definition for `department` whose expression evaluation returns an error
- **WHEN** `refreshNormalAttributes` processes the definition
- **THEN** `department` MUST be removed from `fusionAccount.attributes`
- **AND** `department` MUST be removed from the Velocity evaluation context

#### Scenario: Core schema attribute receives safe default instead of clearing
- **GIVEN** a Fusion account with no valid value for `fusionDisplayAttribute`
- **AND** a Normal definition for the display attribute whose expression evaluates to empty output
- **WHEN** `refreshNormalAttributes` processes the definition
- **THEN** `fusionAttributeSafeDefault` MUST be applied for the display attribute
- **AND** the attribute MUST NOT be left empty

#### Scenario: Static definition with existing value skips evaluation
- **GIVEN** an existing Fusion account with a valid value for a Static Normal definition
- **WHEN** `refreshNormalAttributes` runs
- **THEN** the definition MUST NOT be evaluated
- **AND** the stored value MUST remain unchanged

### Requirement: DefinitionService Velocity caller context does not clone the current bag

`buildVelocityContext` SHALL expose current Fusion account attributes to templates without shallow-copying `attributeBag.current` into a new object that holds those attributes as own properties. Special keys (`identity`, `accounts`, `previous`, `sources`, `account`, `originSource`, `originAccount`, `statuses`, `actions`, `reviews`) SHALL remain own properties on the context object so they override any same-named current attributes, matching pre-change spread-then-assign behavior. Sequential Normal definition writes SHALL still update `fusionAccount.attributes` and the evaluation context for later definitions.

#### Scenario: Later Normal definition sees an earlier write
- **GIVEN** Normal definitions `first` then `full` where `full`’s expression is `"$first"`
- **AND** `first` evaluates to `"Ada"`
- **WHEN** `refreshNormalAttributes` runs
- **THEN** `full` SHALL be `"Ada"`

#### Scenario: Special context keys override current bag names
- **GIVEN** `attributeBag.current.identity` is the string `"not-the-identity-object"`
- **AND** the Fusion account has an identity bag with `name` `"Jane"`
- **AND** a Normal definition expression `"$identity.name"`
- **WHEN** `refreshNormalAttributes` runs
- **THEN** the defined attribute SHALL be `"Jane"`

#### Scenario: Live collection keys override the persisted collection snapshot
- **GIVEN** `attributeBag.current.statuses` is `["baseline"]` from the prior aggregation
- **AND** the current run has added the `reviewer` status to the account
- **AND** a Normal definition expression reporting `$statuses.size()`
- **WHEN** `refreshNormalAttributes` runs
- **THEN** the defined attribute SHALL be `"2"`

#### Scenario: Normal definition named after a live collection key wins for later definitions
- **GIVEN** Normal definitions `statuses` then `copy` where `copy`’s expression is `"$statuses"`
- **AND** `statuses` evaluates to `"custom"`
- **WHEN** `refreshNormalAttributes` runs
- **THEN** `copy` SHALL be `"custom"`

#### Scenario: Render context remains null-prototype at evaluateVelocityTemplate
- **GIVEN** any Normal definition evaluation
- **WHEN** `evaluateVelocityTemplate` builds the render context
- **THEN** `Object.getPrototypeOf(renderContext)` SHALL still be `null`
- **AND** helper keys SHALL still override caller context keys

#### Scenario: Inherited current-bag attributes are visible to templates
- **GIVEN** a Velocity caller context whose prototype is `attributeBag.current`
- **AND** `attributeBag.current` has `firstname` `"Ada"` and `lastname` `"Lovelace"` as own properties
- **AND** a Normal definition expression `"${firstname} ${lastname}"`
- **WHEN** `refreshNormalAttributes` runs
- **THEN** the defined attribute SHALL be `"Ada Lovelace"`
- **AND** own caller-context keys SHALL still override same-named inherited current-bag keys

### Requirement: Define exposes live collection state to Velocity templates

`buildVelocityContext` SHALL expose the Fusion account's live collection state to Velocity templates as own context properties `statuses`, `actions`, and `reviews`, each a string array read from `FusionCollections` when the context is built. These keys SHALL reflect what the current aggregation has decided for the account, including state applied after the account was created in the same run. Define SHALL NOT write collection state into `fusionAccount.attributes`; `syncCollectionAttributesToBag` remains the only writer of collection state into the attribute bag. `previous` SHALL continue to expose `attributeBag.previous`, so the persisted collection snapshot from the prior aggregation stays reachable through `$previous`.

#### Scenario: Unique definition reads a status applied during the current run
- **GIVEN** an identity-origin Fusion account created during this aggregation with no persisted `statuses` attribute
- **AND** the `reviewer` status was added to the account after creation
- **AND** a Unique definition for the Fusion identity attribute whose expression emits `$UUID` only when `statuses` contains `reviewer`
- **WHEN** `refreshUniqueAttributes` runs
- **THEN** the Fusion identity attribute SHALL be a generated UUID

#### Scenario: Unique definition renders empty for an account without the status
- **GIVEN** an identity-origin Fusion account created during this aggregation without the `reviewer` status
- **AND** `skipAccountsWithMissingId` is `true`
- **AND** a Unique definition for the Fusion identity attribute whose expression emits `$UUID` only when `statuses` contains `reviewer`
- **WHEN** `refreshUniqueAttributes` runs
- **THEN** the Fusion identity attribute SHALL remain unset

#### Scenario: Reset regenerates a unique value from live collection state
- **GIVEN** a persisted Fusion account carrying the `reviewer` status that is being reset
- **AND** a Unique definition for the Fusion identity attribute gated on `statuses` containing `reviewer`
- **WHEN** `refreshUniqueAttributes` runs
- **THEN** the Fusion identity attribute SHALL be a newly generated value rather than empty

#### Scenario: Reviews with no pending forms render as an empty list
- **GIVEN** a Fusion account whose reviews collection is empty and which has no persisted `reviews` attribute
- **AND** a Normal definition expression reporting `$reviews.size()`
- **WHEN** `refreshNormalAttributes` runs
- **THEN** the defined attribute SHALL be `"0"`

#### Scenario: Define does not persist collection state into the attribute bag
- **GIVEN** a Fusion account whose live statuses include `reviewer` and whose attribute bag has no `statuses` attribute
- **WHEN** `refreshNormalAttributes` and `refreshUniqueAttributes` run
- **THEN** `fusionAccount.attributes` SHALL still have no `statuses` attribute

#### Scenario: Previous attributes still expose the prior collection snapshot
- **GIVEN** a persisted Fusion account whose `attributeBag.previous` carries `statuses` `["baseline"]`
- **AND** the current run has added the `reviewer` status to the account
- **AND** a Normal definition expression reporting `$previous.statuses.size()`
- **WHEN** `refreshNormalAttributes` runs
- **THEN** the defined attribute SHALL be `"1"`

### Requirement: Reviewer status reaches Normal definitions only after reviewer registration

Reviewer state applied from a persisted `reviewer:<sourceId>` action SHALL be live in the Velocity context for Normal definitions, because reviewer layers are applied before attribute processing when a persisted Fusion account is processed. For a Fusion account created from an identity during the same aggregation, global reviewer registration happens after that account's Normal definitions have run, so Normal definitions SHALL NOT be required to observe the `reviewer` status on the run the account is created. Unique definitions SHALL observe it, because they evaluate during output after reviewer registration.

#### Scenario: Normal definition sees a persisted reviewer action
- **GIVEN** a persisted Fusion account carrying a `reviewer:<sourceId>` action
- **AND** a Normal definition expression that reports whether `actions` contains that reviewer action
- **WHEN** the account is processed and `refreshNormalAttributes` runs
- **THEN** the defined attribute SHALL report the reviewer action as present

#### Scenario: Normal definition does not see global reviewer status on the creating run
- **GIVEN** an identity whose Fusion account is created during this aggregation and who is a global reviewer
- **AND** a Normal definition expression that reports whether `statuses` contains `reviewer`
- **WHEN** the identity is processed and `refreshNormalAttributes` runs
- **THEN** the defined attribute SHALL report the `reviewer` status as absent
- **AND** a Unique definition evaluated for the same account during output SHALL report it as present

### Requirement: Disabled identity scope excludes identity data from Define

When `includeIdentities` is `false`, DefinitionService SHALL NOT expose the identity bag, identity alias, or an Identities origin snapshot from managed-origin Fusion accounts through the Velocity context. Managed account snapshots and current mapped attributes SHALL remain available. Identity-origin Fusion accounts explicitly created for required support identities, such as global reviewers, SHALL retain their own identity context.

The display attribute override SHALL still apply to managed-origin Fusion accounts with a correlated managed origin (originating managed source account `uncorrelated === false`) when `includeIdentities` is `false`: `fusionDisplayAttribute` SHALL be the identity alias in preference to Normal or Unique definition output. Uncorrelated managed-origin Fusion accounts SHALL keep display values from mapping and definitions. When the override is eligible but no identity alias resolves, DefinitionService SHALL NOT blank the attribute; evaluation SHALL fall through to definition output and then to the existing core-schema safe default.

#### Scenario: Normal definition cannot read identity attributes when identity scope is disabled
- **GIVEN** `includeIdentities` is `false`
- **AND** a managed-origin Fusion account has an identity bag with `department` `"Identity HR"`
- **AND** a Normal definition expression `"$!identity.department"`
- **WHEN** `refreshNormalAttributes` runs
- **THEN** the defined attribute SHALL be absent

#### Scenario: Identities origin snapshot stays excluded from Velocity when identity scope is disabled
- **GIVEN** `includeIdentities` is `false`
- **AND** a managed-origin Fusion account has an `Identities` origin snapshot
- **AND** a Normal definition that reads that snapshot through `$sources`
- **WHEN** `refreshNormalAttributes` runs
- **THEN** the defined attribute SHALL NOT take a value from the `Identities` origin snapshot

#### Scenario: Identity alias is not a Velocity value for managed-origin accounts when identity scope is disabled
- **GIVEN** `includeIdentities` is `false`
- **AND** a managed-origin Fusion account has a resolvable identity alias
- **AND** a Normal definition expression that reads the identity alias from the identity context
- **WHEN** `refreshNormalAttributes` runs
- **THEN** the defined attribute SHALL NOT equal that identity alias solely because identity context exposed it

#### Scenario: Alias overrides a Unique display definition when identity scope is disabled
- **GIVEN** `includeIdentities` is `false`
- **AND** a new managed-origin Fusion account whose originating managed source account has `uncorrelated === false`
- **AND** an identity layer supplies identity alias `"aanderson"`
- **AND** a Unique definition for `fusionDisplayAttribute` that evaluates to `"generated-display"`
- **WHEN** `refreshUniqueAttributes` runs
- **THEN** `fusionDisplayAttribute` SHALL be `"aanderson"`

#### Scenario: Alias overrides a Normal display definition when identity scope is disabled
- **GIVEN** `includeIdentities` is `false`
- **AND** a new managed-origin Fusion account whose originating managed source account has `uncorrelated === false`
- **AND** an identity layer supplies identity alias `"aanderson"`
- **AND** a Normal definition for `fusionDisplayAttribute` that evaluates to `"Definition Display Name"`
- **WHEN** `refreshNormalAttributes` runs
- **THEN** `fusionDisplayAttribute` SHALL be `"aanderson"`

#### Scenario: Unavailable alias falls through to a non-empty Normal definition
- **GIVEN** `includeIdentities` is `false`
- **AND** a new managed-origin Fusion account whose originating managed source account has `uncorrelated === false`
- **AND** no identity alias resolves
- **AND** a Normal definition for `fusionDisplayAttribute` that evaluates to a non-empty value
- **WHEN** `refreshNormalAttributes` runs
- **THEN** `fusionDisplayAttribute` SHALL be that definition value
- **AND** the attribute SHALL NOT be left empty

#### Scenario: Unavailable alias falls through to the safe default when the Normal definition is empty
- **GIVEN** `includeIdentities` is `false`
- **AND** a new managed-origin Fusion account whose originating managed source account has `uncorrelated === false`
- **AND** no identity alias resolves
- **AND** a Normal definition for `fusionDisplayAttribute` that evaluates to an empty value
- **WHEN** `refreshNormalAttributes` runs
- **THEN** `fusionDisplayAttribute` SHALL be the existing core-schema safe default
- **AND** the attribute SHALL NOT be left empty

#### Scenario: Unavailable alias does not skip Unique display generation
- **GIVEN** `includeIdentities` is `false`
- **AND** a new managed-origin Fusion account whose originating managed source account has `uncorrelated === false`
- **AND** no identity alias resolves
- **AND** a Unique definition for `fusionDisplayAttribute` that evaluates to a non-empty value
- **WHEN** `refreshUniqueAttributes` runs
- **THEN** `fusionDisplayAttribute` SHALL be that generated value

#### Scenario: Uncorrelated managed origin still uses definition output when identity scope is disabled
- **GIVEN** `includeIdentities` is `false`
- **AND** a managed-origin Fusion account whose originating managed source account has `uncorrelated === true`
- **AND** an identity layer is attached
- **AND** a Normal definition for `fusionDisplayAttribute` that evaluates to `"Definition Display Name"`
- **WHEN** `refreshNormalAttributes` runs
- **THEN** `fusionDisplayAttribute` SHALL be `"Definition Display Name"`

#### Scenario: Persisted managed-origin Fusion account stays override-ineligible while identity flag follows identity origin
- **GIVEN** `includeIdentities` is `false`
- **AND** a Fusion account loaded from a persisted Fusion account whose originating managed source account was correlated
- **AND** `isIdentity` is false because the account was not built from an identity origin
- **AND** the display attribute already has a definition-generated value
- **WHEN** `refreshNormalAttributes` runs
- **THEN** the persisted display attribute SHALL remain unchanged

#### Scenario: Identity scope enabled still applies the alias on a correlated managed origin
- **GIVEN** `includeIdentities` is `true`
- **AND** a new managed-origin Fusion account whose originating managed source account has `uncorrelated === false`
- **AND** an identity layer supplies identity alias `"aanderson"`
- **WHEN** the display attribute override runs
- **THEN** `fusionDisplayAttribute` SHALL be `"aanderson"`

#### Scenario: Identity-origin support account retains identity context when identity scope is disabled
- **GIVEN** `includeIdentities` is `false`
- **AND** an identity-origin Fusion account created for a required support identity such as a global reviewer
- **AND** a Normal definition expression `"$!identity.department"`
- **WHEN** `refreshNormalAttributes` runs
- **THEN** the defined attribute SHALL take the identity bag value
- **AND** the display attribute override SHALL still use that account’s identity alias

### Requirement: Normal definition evaluation is synchronous per definition

`processNormalDefinition` SHALL NOT return a Promise. `refreshNormalAttributes` MAY remain async for its public signature but SHALL NOT await a Promise per Normal definition that only performs synchronous Velocity evaluation.

#### Scenario: Falsy evaluation still clears
- **GIVEN** an existing Fusion account with attribute `formattedDate` `"2024-01-15"`
- **AND** a Normal definition for `formattedDate` whose expression evaluates to empty
- **WHEN** `refreshNormalAttributes` processes the definition
- **THEN** `formattedDate` MUST be removed from `fusionAccount.attributes`

### Requirement: evaluateVelocityTemplate does not debug-log every render

`evaluateVelocityTemplate` SHALL NOT call the connector-sdk `logger.debug` for the expression, cache miss, or result on the evaluation path. Template compile caching and null-prototype helper merge SHALL remain.

#### Scenario: Template still renders without debug logging
- **GIVEN** expression `"$firstName"` and context `{ firstName: "John" }`
- **WHEN** `evaluateVelocityTemplate` runs
- **THEN** the result SHALL be `"John"`
- **AND** the call SHALL NOT require debug logging to be enabled

---

### Requirement: Record unique registration processes accounts in bounded parallel batches

`registerUniqueValuesFromRecordManagedAccounts` SHALL register eligible Record managed accounts using bounded parallel batches. Batch size SHALL be the Fusion parallel batch size (`max(1, min(managedAccountsBatchSize, 12))`). Inserting an already-known unique attribute value via `registerUniqueAttributes` SHALL NOT take `locks.withLock` for key `unique:${definition.name}`. Check-then-add of a newly generated value SHALL still use that lock (`tryRegisterUniqueValue`). The method SHALL still apply the registration plan (selective Map for `mapTargets`, passthrough names, skip missing values) and SHALL NOT run Normal or Unique Velocity generation. The set of registered values SHALL be independent of batching (same members as a serial walk of the same input list).

#### Scenario: Parallel registration yields the same unique set as a serial walk

- **GIVEN** 25 Record managed accounts each with a distinct mappable unique attribute value
- **AND** Fusion parallel batch size is 12
- **WHEN** `registerUniqueValuesFromRecordManagedAccounts` runs
- **THEN** all 25 values SHALL be present in the unique registry for that attribute
- **AND** registration SHALL have used more than one batch

#### Scenario: Unique-set writes remain lock-serialized per attribute name

- **GIVEN** two Record managed accounts that register values for the same unique attribute name in one batch
- **WHEN** record unique registration runs
- **THEN** `registerUniqueAttributes` SHALL NOT call `withLock` with key `unique:` plus that attribute name
- **AND** the unique registry SHALL contain each distinct value once

#### Scenario: Existing-value registration does not take the unique registry lock

- **GIVEN** two Record managed accounts that register values for the same unique attribute name in one batch
- **WHEN** record unique registration runs
- **THEN** `registerUniqueAttributes` SHALL NOT call `withLock` with key `unique:` plus that attribute name
- **AND** the unique registry SHALL contain each distinct value once

#### Scenario: Missing values still skip without error

- **GIVEN** a Record managed account with no value for a unique definition name
- **WHEN** record unique registration runs in a parallel batch
- **THEN** registration SHALL skip that attribute
- **AND** processing SHALL continue for remaining accounts

### Requirement: Registering existing unique values does not take the unique registry lock

`DefinitionService.registerUniqueAttributes` SHALL add each present unique-definition value to the in-memory registered set without `locks.withLock` for `unique:${definition.name}`. It SHALL NOT await between locating the per-attribute set and `Set.add`. Missing values SHALL still be skipped. Collision-safe insert of a newly generated value SHALL remain in `tryRegisterUniqueValue` under that lock.

#### Scenario: Refresh unique register does not enter unique lock

- **GIVEN** a Fusion account with an existing Unique attribute value
- **WHEN** `registerUniqueAttributes` runs
- **THEN** `withLock` SHALL NOT be called with key `unique:` plus that attribute name
- **AND** the value SHALL be present in the registered set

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

### Requirement: Normal definitions honor the refresh flag per definition

When `DefinitionService.refreshNormalAttributes` processes Normal attribute definitions, each definition SHALL respect its configured `refresh` flag in combination with account refresh signals. A definition with `refresh: false` SHALL NOT be evaluated when the Fusion account has an existing value, is not being reset, force attribute refresh is disabled, and `needsRefresh` is false. A definition with `refresh: true` SHALL still be evaluated on every aggregation even when `needsRefresh` is false.

#### Scenario: refresh false skips unchanged account

- **GIVEN** a Normal definition with `refresh: false` and an existing non-empty attribute value
- **AND** the Fusion account has `needsRefresh: false` and `needsReset: false`
- **AND** force attribute refresh is disabled
- **WHEN** `refreshNormalAttributes` runs
- **THEN** the definition SHALL NOT be evaluated
- **AND** the stored attribute value SHALL remain unchanged

#### Scenario: refresh true runs every aggregation

- **GIVEN** a Normal definition with `refresh: true`
- **AND** the Fusion account has `needsRefresh: false`
- **WHEN** `refreshNormalAttributes` runs
- **THEN** the definition SHALL be evaluated
- **AND** a newly rendered value SHALL replace the previous value when evaluation succeeds

#### Scenario: needsRefresh triggers refresh false definitions

- **GIVEN** a Normal definition with `refresh: false` and an existing value
- **AND** the Fusion account has `needsRefresh: true` because underlying managed source data changed
- **WHEN** `refreshNormalAttributes` runs
- **THEN** the definition SHALL be evaluated

#### Scenario: force attribute refresh triggers refresh false definitions

- **GIVEN** a Normal definition with `refresh: false` and an existing value
- **AND** Developer Settings force attribute refresh is enabled for the run
- **WHEN** `refreshNormalAttributes` runs
- **THEN** the definition SHALL be evaluated

### Requirement: Account-level Define entry does not force all accounts when any definition refreshes

`refreshNormalAttributes` SHALL enter the Normal definition loop when the Fusion account has `needsRefresh`, `needsReset`, or force attribute refresh enabled, or when at least one Normal definition has `refresh: true` and is eligible for evaluation on that account. It SHALL NOT treat the presence of any refresh-enabled definition in connector configuration as forcing Define for every Fusion account regardless of account refresh state.

#### Scenario: Stale account skips Define when no refresh true definitions apply

- **GIVEN** connector configuration where every Normal definition has `refresh: false`
- **AND** a Fusion account with `needsRefresh: false` and populated attribute values
- **WHEN** `refreshNormalAttributes` runs
- **THEN** the method SHALL return without evaluating definitions

### Requirement: Normal Define reuses one render context per account refresh pass

During a single `refreshNormalAttributes` invocation for one Fusion account, `evaluateVelocityTemplate` SHALL NOT shallow-copy the full caller context on every definition evaluation. The implementation SHALL build one null-prototype render context per refresh pass, merge helpers once, and update that context with each definition write so later definitions observe earlier writes.

#### Scenario: Later definition sees earlier write without per-eval full copy

- **GIVEN** Normal definitions `first` then `second` where `second` expression references `$first`
- **WHEN** `refreshNormalAttributes` runs
- **THEN** `second` SHALL reflect the value written by `first`
- **AND** `Object.getPrototypeOf(renderContext)` SHALL be `null` for each evaluation

#### Scenario: Helper keys override caller context keys

- **GIVEN** a Velocity evaluation during Normal Define
- **WHEN** the render context is constructed for that refresh pass
- **THEN** exported context helpers SHALL remain accessible
- **AND** helper keys SHALL override same-named caller properties

### Requirement: ProcessUniqueDefinition preserves existing identity and display attributes during reset

When `processUniqueDefinition` evaluates a Unique attribute on an existing Fusion account (`isExistingFusionAccount === true`) that already has a valid value for `fusionIdentityAttribute` or `fusionDisplayAttribute`, it SHALL register that existing value in the unique registry and return without regenerating it, even when `needsReset` is `true`.

#### Scenario: Existing Fusion account preserves name when needsReset is true

- **GIVEN** an existing Fusion account with `name` `"barrett.cline"` and `needsReset: true`
- **AND** a Unique definition for `name`
- **WHEN** `processUniqueDefinition` runs for `name`
- **THEN** `name` SHALL remain `"barrett.cline"`
- **AND** `"barrett.cline"` SHALL be registered in the unique registry for `name`
