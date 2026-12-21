# Production rollout with existing identities

Use this guide when **Identity Fusion NG** is introduced into a live ISC tenant where people already have identities and authoritative managed sources (for example Workday or another HR system). The goal is to move each person to a **Fusion account** on the Fusion source and then to a **Fusion identity profile**, replacing the profiles that today compose identities from those managed sources. Legacy profiles exist **side by side** with the Fusion profile only during migration.

This guide does **not** apply when upgrading from Identity Fusion v1.x — see [Migrating from Identity Fusion v1](migrating-from-identity-fusion-v1.md). For historical archive patterns, see [Two-stage historical record reconciliation](two-stage-historical-record-reconciliation.md).

**Configuration reference:** [Source Settings](../../configuration/source.md) · [Connection Settings](../../configuration/connection.md)

**Related guides:** [Configuring sources and scope](../configuration/configuring-sources-and-scope.md) · [Managing correlation](../configuration/managing-correlation.md) · [Matching identities](../configuration/matching-identities.md) · [Analyze changes with dry-run](../operation/analyze-with-dry-run.md) · [Testing and validation](../validation-and-troubleshooting/testing-and-validation.md)

!!! note "Didactic guide"
    This page explains **how and when** to roll out Fusion in production. For field keys, types, defaults, and constraints, see the linked **Configuration reference**.

---

## Overview

Migration has two tracks that must stay in order:

| Track | Outcome |
| --- | --- |
| **1 — Fusion accounts** | Authoritative managed sources are configured in Fusion; aggregations produce **correlated Fusion accounts** whose attributes match what the new identity profile will need. **Include identities in the scope?** stays **off** for the main population. |
| **2 — Identity profile cutover** | A **shadow** Fusion identity profile (higher priority than legacy profiles) is validated with **per-identity refresh** on pilots, then waves, before legacy profiles are decommissioned. **Do not** run an organization-wide identity refresh until pilots succeed. |

```mermaid
flowchart LR
    subgraph track1 [Track 1 — Connector]
        MS[Managed sources in Fusion] --> FA[Fusion accounts + attributes]
    end
    subgraph track2 [Track 2 — ISC profiles]
        FP[Fusion profile higher priority]
        PILOT[Per-identity refresh pilots]
        WAVE[Waves then decommission legacy]
    end
    FA --> FP
    FP --> PILOT
    PILOT --> WAVE
```

---

## Prerequisites

- Identity Fusion NG connector uploaded to the tenant (SailPoint CLI or your organization’s process).
- [Personal Access Token](../../reference/pat-scopes.md) with scopes required for your planned settings (Match, correlation, batching, and so on).
- Authority to change sources, identity profiles, lifecycle states, and provisioning plans.
- A documented **pilot cohort** and rollback plan (including lowering Fusion profile priority if composition is wrong).

---

## End state

| Layer | Target |
| --- | --- |
| **ISC** | Identities use the **Fusion identity profile**; legacy profiles for the same managed sources are decommissioned. |
| **Fusion source** | One correlated Fusion account per person in scope, with attributes that drive lifecycle and access. |
| **Managed sources** | Listed under Fusion **Authoritative account sources**; contributor accounts appear on Fusion `accounts` with correlation as configured. |

A person is a **Fusion identity** when their identity is on the Fusion profile and owns a correlated account on the Fusion source — not merely when a Fusion account exists while the identity still sits on a legacy profile.

---

## Managed sources and identity scope

For typical rollout **with authoritative managed sources**:

- Add those sources to Fusion directly. The Match baseline is built from **correlated managed accounts**, existing Fusion accounts, and prior processing — not from a bulk identity search.
- Leave **Include identities in the scope?** set to **No** for the migrate cohort.

Enable **identity scope** only in the exceptional case where you **keep** other identity profiles and need Fusion Map or Define to enrich identities from those profiles **without** those identities participating in Match. See [Configuring sources and scope — Do you need identities in scope?](../configuration/configuring-sources-and-scope.md#do-you-need-identities-in-scope).

---

## Track 1 — Fusion accounts before profile risk {#track-1-fusion-accounts-before-profile-risk}

Complete this track before raising profile priority for production cutover.

### Step 1 — Stand up the Fusion source

1. Create the Fusion source and configure **Connection Settings**.
2. Add **Authoritative account sources** with attribute mappings for attributes you need on the Fusion account.
3. Keep **Include identities in the scope?** set to **No** unless you fit the exceptional case above.
4. Consider leaving the Fusion source **non-authoritative** in ISC until Track 1 validation finishes so unintended non-matches do not mass-create identities.

See [Getting started — Setup checklist](../../getting-started/index.md#setup-checklist).

### Step 2 — Discover schema and entitlements

1. Run **Discover Schema**; set account **id** and **name** attributes.
2. Run **Entitlement Aggregation** on the Fusion source before account aggregation.

### Step 3 — Pilot ingestion volume

Limit the first aggregations with source filters, **Aggregation batch size**, or a known pilot slice. See [Configuring sources and scope — Progressive Onboarding Ramp](../configuration/configuring-sources-and-scope.md#configuring-managed-sources).

During large initial loads, set **Correlation mode** to **Do not correlate** if PATCH volume must be staged — see [Managing correlation](../configuration/managing-correlation.md).

### Step 4 — Attribute parity

Run account aggregation and compare Fusion accounts (and linked identities still on legacy profiles) against **today’s** authoritative profile output:

- Critical identity attributes used by lifecycle and provisioning.
- Multi-source merge behavior (Map / Define).

Adjust mappings and definitions until pilots match **expected** results. Use [Analyze changes with dry-run](../operation/analyze-with-dry-run.md) before changing Match thresholds.

!!! warning "Disabled Fusion accounts"
    New Fusion accounts may start **disabled** until the identity profile provisioning plan enables them. See [Troubleshooting — Accounts disabled after first aggregation](../validation-and-troubleshooting/troubleshooting.md).

### Step 5 — Correlation and Match

1. Move **Correlation mode** to **Correlate missing accounts on aggregation** when ready for Fusion-driven PATCH correlation (or use reverse correlation if ISC rules own the link).
2. Enable **Attribute Matching Settings** for secondary sources when deduplication is required.
3. Validate with dry-run and pilot aggregations; monitor `PHASE 3–4` in logs — [Monitor aggregation progress](../operation/monitor-aggregation-progress.md) · [Config to account-list phases](../../reference/config-to-phases.md).

### Step 6 — Scale the managed population

Remove batch limits and filters for the full cohort. Mark the Fusion source **Authoritative** in ISC when Fusion must own identity-creation and correlation decisions ([umbrella mode](../../glossary.md#deployment-and-integration)).

**Track 1 gate:** Every identity in the migrate cohort has a Fusion account with attributes you accept as the **primary source** for the new identity profile.

---

## Profile cutover (Track 2) {#profile-cutover-track-2}

Profile changes **recompose** identities. Lifecycle transitions and role assignments can fire when rules or attributes differ. Treat cutover as high risk.

Shared steps below also apply to [Migrating from Identity Fusion v1](migrating-from-identity-fusion-v1.md) after Fusion accounts exist on the new connector.

### Design the Fusion identity profile

1. Map lifecycle states, provisioning, and identity attribute composition so results match the legacy profile **or** a signed target state.
2. Treat Fusion NG account and identity-backed attributes as the **main inputs** to those rules.

### Create a shadow profile

1. Create a new identity profile bound to the **Fusion** source.
2. Set its priority **higher** than every legacy profile it will replace for the same population.
3. **Do not** run an organization-wide **identity refresh** at this step. Priority alone does not move identities until refresh or recomposition runs.

### Pilot with per-identity refresh

1. Select a small pilot set (mixed cases: multi-source people, edge attributes, contractors if in scope).
2. Record **before** state: identity profile, lifecycle, roles, and critical attributes.
3. Ensure Fusion aggregation is current for those people (Track 1).
4. Run **per-identity refresh** in ISC for **each pilot identity only** — not a tenant-wide refresh.
5. Compare **after** state to **before** and to expected composition. Confirm the identity sits on the Fusion profile and the Fusion account remains correlated.

### Fix loop

If composition is wrong:

1. **Lower** the Fusion profile priority below legacy profiles so a broad refresh cannot pull more identities onto a broken profile.
2. Fix Fusion Map, Define, mappings, or profile rules.
3. Re-run Fusion aggregation if connector output changed.
4. Repeat **per-identity refresh** on the same pilots until results are acceptable.

### Waves and completion

1. Expand with additional pilots or small waves; use **per-identity refresh** per wave.
2. Optionally run an organization-wide identity refresh only when you deliberately want a single bulk pass and fix loops have been stable at scale. Many teams complete migration with waves only.
3. Decommission legacy identity profiles after sign-off: no required population remains on old profiles, and access or provisioning behavior is satisfied by Fusion.

---

## Pilot operator checklist {#pilot-operator-checklist}

| # | Check |
| --- | --- |
| 1 | Fusion account aggregation is current for the pilot identity. |
| 2 | Fusion identity profile priority is **above** legacy profiles (shadow mode). |
| 3 | **Per-identity refresh** runs for that identity only. |
| 4 | Profile, lifecycle, roles, and key attributes are compared to the recorded **before** state. |
| 5 | On failure: **lower** Fusion profile priority, fix configuration, repeat from step 1. |

---

## Checkpoint summary

| # | Track | Checkpoint |
| --- | --- | --- |
| 1 | 1 | Fusion source connected; managed authoritative sources configured; identity scope **off** |
| 2 | 1 | Discover Schema and Entitlement Aggregation complete |
| 3 | 1 | Pilot aggregations; optional **Do not correlate** / batch ramp |
| 4 | 1 | Attribute parity vs legacy profile on pilots |
| 5 | 1 | Correlation and Match validated (dry-run where applicable) |
| 6 | 1 | Full cohort Fusion accounts; authoritative Fusion when required |
| 7 | 2 | Fusion profile designed; shadow profile at higher priority |
| 8 | 2 | **Per-identity refresh** pilots pass |
| 9 | 2 | Waves complete; legacy profiles decommissioned |

---

## Related resources

| Topic | Guide |
| --- | --- |
| Upgrade from Fusion v1 | [Migrating from Identity Fusion v1](migrating-from-identity-fusion-v1.md) |
| Scope and umbrella mode | [Configuring sources and scope](../configuration/configuring-sources-and-scope.md) |
| API performance at scale | [Tune API performance](../operation/tune-api-performance.md) |
| Symptom recovery | [Troubleshooting](../validation-and-troubleshooting/troubleshooting.md) |
