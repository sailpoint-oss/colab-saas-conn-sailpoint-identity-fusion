# Migration from Previous Identity Fusion Versions

This guide describes how to migrate from an earlier Identity Fusion connector to **Identity Fusion NG** with minimal disruption. The connector track uses the existing (old) Fusion source as a **managed source**, then swaps in original managed sources and validates Fusion accounts. The profile track follows the same **shadow profile and per-identity refresh** pattern as [Production rollout with existing identities](existing-identities-production-rollout.md#profile-cutover-track-2), so lifecycle and role changes stay controlled.

!!! info "Video walkthrough"

    A step-by-step migration demo is available on YouTube: [https://youtu.be/Gy4eiSgtq_0](https://youtu.be/Gy4eiSgtq_0).

**Related guides:** [Production rollout with existing identities](existing-identities-production-rollout.md) · [Mapping attributes](../configuration/mapping-attributes.md) · [Matching identities](../configuration/matching-identities.md) · [Troubleshooting](../validation-and-troubleshooting/troubleshooting.md)

---

## Overview

| Phase | Goal |
| --- | --- |
| **1. Add Identity Fusion NG with old source only** | New Fusion source uses the old Fusion as the **only** managed source; **no** identity scope, attribute definitions, reviewers, automatic reports, or Attribute Matching Settings. |
| **2. Discover schema and aggregate once** | Run **Discover Schema**, select id/name attributes, aggregate once; validate new Fusion accounts. |
| **3. Replace old source with originals; add attribute definitions** | Remove old Fusion from the source list; add original managed sources; configure Attribute Definitions; aggregate and verify. |
| **4. Attribute parity (Track 1 gate)** | Confirm Fusion accounts and attributes match what the new Fusion profile will need before profile cutover. |
| **5. Profile cutover with per-identity refresh** | Shadow Fusion profile above the legacy Fusion profile; pilots via **per-identity refresh**; waves — **no** organization-wide refresh until pilots pass. See [Profile cutover](existing-identities-production-rollout.md#profile-cutover-track-2). |
| **6. Finish Attribute Matching Settings** | Configure Match and Review; optional authoritative Fusion; identity scope or reports only if required. |
| **7. Decommission** | Retire the old Fusion identity profile and old Fusion source after verification. |

---

## Prerequisites

- Identity Fusion NG connector available in your ISC tenant (uploaded via SailPoint CLI or your organization’s process).
- Existing Identity Fusion (legacy) source and identity profile in place.
- Access to modify sources, identity profiles, and to run aggregation and **per-identity refresh**.

---

## Phase 1: Add Identity Fusion NG with the old source only

1. **Create a new source** in ISC using the **Identity Fusion NG** connector.
    - Do **not** mark it Authoritative yet (onboard accounts from the old Fusion first).
2. **Configure Connection Settings** (ISC API URL, Personal Access Token).
3. **Source Settings → Scope**
    - Set **Include identities in the scope?** to **No**.
4. **Source Settings → Sources**
    - Add the **old Identity Fusion source** as the **only** **Authoritative account sources** entry.
    - Set **Source name** to match the old Fusion source name in ISC exactly (case-sensitive).
    - Ensure **Attribute Mappings** cover the attributes you need.
5. **Do not configure** at this stage:
    - **Attribute Definitions**
    - **Attribute Matching Settings** (Matching or Review)
    - Reviewers or **Owner is global reviewer?**
    - **Automatic reports**

**Result:** Identity Fusion NG reads only from the old Fusion source, with mappings but without definitions, Match, or review.

---

## Phase 2: Discover schema and aggregate once

1. **Run Discover Schema** on the new Identity Fusion NG source.
2. **Select the correct ID and name attributes** for the account schema.
3. **Run account aggregation** on Identity Fusion NG.
    - Aggregate the old Fusion source first if its data may be stale.
4. **Verify in ISC**
    - Fusion accounts exist on the new source; spot-check attributes, managed account links, and identifiers.

**Result:** New Fusion accounts exist; ready to switch to original managed sources.

---

## Phase 3: Replace old source with originals; add attribute definitions

1. **Update Source Settings → Sources**
    - **Remove** the old Fusion source.
    - **Add** the original managed account sources from production.
2. **Configure Attribute Definitions** (account ID, name, and other generated attributes).
3. **Run aggregation again** on Identity Fusion NG.
4. **Verify** accounts with original sources and definitions in place.

**Result:** Identity Fusion NG uses original managed sources and your chosen definitions.

---

## Phase 4: Attribute parity before profile cutover

Before any identity profile change:

1. Compare pilot identities (still on the **legacy Fusion profile**) to Fusion account output — attributes that the **new** profile will map into lifecycle and provisioning.
2. Fix Map, Define, or mappings until results match the legacy Fusion profile behavior **or** your signed target.
3. Use [Analyze changes with dry-run](../operation/analyze-with-dry-run.md) if you are about to introduce Match thresholds later in phase 6.

Do not raise Fusion profile priority for cutover until this gate passes. Full Track 1 context: [Production rollout with existing identities — Track 1](existing-identities-production-rollout.md#track-1-fusion-accounts-before-profile-risk).

---

## Phase 5: Profile cutover with per-identity refresh

Follow [Profile cutover (Track 2)](existing-identities-production-rollout.md#profile-cutover-track-2) and the [pilot operator checklist](existing-identities-production-rollout.md#pilot-operator-checklist), with these v1-specific notes:

1. **Create the new identity profile** for Identity Fusion NG with lifecycle and provisioning aligned to the old Fusion profile (or target state).
2. Set the new profile’s priority **higher than the legacy Fusion identity profile** (not only HR or AD profiles).
3. **Do not** run an organization-wide **identity refresh** when the profile is created.
4. Run **per-identity refresh** on a small pilot set; validate profile, lifecycle, roles, and attributes.
5. On failure, **lower** the new profile priority, fix Fusion or profile rules, and repeat pilots.
6. Migrate the remaining population in waves with **per-identity refresh** until no required identity remains on the legacy Fusion profile.

**Result:** Identities that belonged to the legacy Fusion profile now sit on the Identity Fusion NG profile with correlated Fusion accounts.

---

## Phase 6: Finish Attribute Matching Settings and tweaks

With profile cutover complete for the migrate cohort:

1. **Configure Attribute Matching Settings** — [Matching identities](../configuration/matching-identities.md).
2. Add identity scope, review forms, or automatic reports only when needed (most v1 cutovers keep **Include identities in the scope?** off when authoritative managed sources are in Fusion).
3. Mark Identity Fusion NG **Authoritative** in ISC when Fusion must own identity creation and correlation.

**Result:** Identity Fusion NG is fully configured for ongoing operations.

---

## Phase 7: Decommission the old profile and old Fusion source

1. **Confirm migration**
    - No critical identities on the legacy Fusion identity profile.
    - Reporting, access, and provisioning are satisfied by the new Fusion source and profile.
2. **Decommission the old identity profile** per your change process.
3. **Decommission the old Fusion source** and connector when no longer needed.

**Result:** Identity Fusion NG is the single Fusion source and profile in use.

---

## Summary

| Step | Action |
| --- | --- |
| 1 | Add Identity Fusion NG; old Fusion as **only** managed source; **no** definitions, Match, reviewers, or reports; **no** identity scope. |
| 2 | **Discover Schema**; aggregate once; validate Fusion accounts. |
| 3 | Replace old Fusion with **original** sources; **Attribute Definitions**; aggregate and verify. |
| 4 | **Attribute parity** gate before profile work. |
| 5 | Shadow Fusion profile; **per-identity refresh** pilots and waves — not org-wide refresh until safe. |
| 6 | Finish **Attribute Matching Settings** and authoritative flag if needed. |
| 7 | Decommission legacy Fusion profile and source. |

**Next steps:**

- [Production rollout with existing identities](existing-identities-production-rollout.md) — brownfield tenants without legacy Fusion.
- [Tune API performance](../operation/tune-api-performance.md) · [Troubleshooting](../validation-and-troubleshooting/troubleshooting.md)
