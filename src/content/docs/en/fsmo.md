---
title: "FSMO roles"
---

Active Directory replicates **multi-master**: any DC accepts writes. But a few operations cannot be done in two places at once — they need a **single master** to avoid conflicts. These are the **FSMO** roles (*Flexible Single Master Operations*). Samba exposes **seven**: the five classic Active Directory roles, plus two for the directory-integrated DNS partitions. At any moment, each role is held by **one single DC**.

:::note[Forest and domain in Samba / CNDS]
In full Active Directory a forest can hold several domains (trees, child domains). **Samba, as an AD DC, handles only one domain per forest**: no child domain, no domain tree. The forest is therefore just a wrapper around a single domain, and the **Domain Naming Master** is effectively idle (no domain to add). CNDS follows this model: **one `SambaDomain` = one domain = one forest**. To link several domains, you deploy independent forests and connect them with [trusts](/en/reference/trust/) (`SambaTrust`, *external* or *forest*), exactly as toward a Windows AD.
:::

## The seven roles

| Role | Scope | What it does | What its loss causes during the downtime |
|---|---|---|---|
| **Schema Master** | forest | the only DC allowed to modify the directory schema | no schema change possible (extension, installing an app that extends the schema). **Zero impact** on day-to-day operation |
| **Domain Naming Master** | forest | adding/removing domains and application partitions | cannot add or remove a domain or partition. **Zero** day-to-day impact |
| **RID Master** | domain | hands DCs blocks of **RIDs** (relative identifiers) needed to create objects | each DC draws from the block it already holds: as long as it has some, creation stays normal. Only a **long** outage combined with a DC exhausting its block stops that DC from creating new users/groups/computers |
| **PDC Emulator** | domain | authoritative time source (root of the domain NTP hierarchy), preferred target for password changes, account-lockout processing, default target for GPO editing | **the most sensitive role.** Time drift across the domain (→ Kerberos skew), account lockouts and just-changed passwords handled less well (a login right after a password change may fail), GPO editing to redirect by hand |
| **Infrastructure Master** | domain | keeps **cross-domain** references up to date (SID ↔ name mapping) | cross-domain group memberships show as SIDs instead of names. **Moot** in a single-domain forest, or if every DC is a global catalog |
| **DomainDnsZones** | DNS partition (domain) | infrastructure master of the domain DNS partition | cross-reference cleanup for that partition is paused. **DNS resolution keeps working normally** |
| **ForestDnsZones** | DNS partition (forest) | same for the forest DNS partition | same — DNS resolution keeps working normally |

## Why spread them

A freshly promoted DC holds all **seven roles**. If it goes down, you lose all seven at once. Spreading them across several DCs **shrinks the blast radius**: losing one DC takes out only the roles it held, and the others keep being served by their holders.

## How CNDS spreads the roles

CNDS spreads the roles **automatically**, with no manual step: on **scale-up** (`spec.dcs[].count` grows) they are transferred live to the new DCs; on **scale-down** they are consolidated onto the survivors **before** the targeted DC is removed.

The algorithm is a **deterministic round-robin**: the seven roles, in a fixed order (`schema, naming, pdc, rid, infrastructure, domaindns, forestdns`), are handed out one by one over the **writable** DCs, following their **global order** — the order the sets are declared in `spec.dcs`, times their `count` (RODCs are excluded, they hold no role). No role is "more separated" than another: it is a **flat** round-robin. Being deterministic, every agent computes the same plan and exactly one DC targets each role, with no leader election.

With **two DCs**, placement lands as:

| DC | Roles |
|---|---|
| dc-0 | schema, pdc, infrastructure, forestdns |
| dc-1 | naming, rid, domaindns |

### Placement follows order, not zones

Take your case: one DC in zone `a`, two in zone `b`.

```yaml
dcs:
  - name: a
    count: 1
    placement:
      nodeSelector: { topology.kubernetes.io/zone: a }
  - name: b
    count: 2
    placement:
      nodeSelector: { topology.kubernetes.io/zone: b }
```

The global order is `a-0`, `b-0`, `b-1` (declaration order, then index within the set). The round-robin gives:

| DC | Zone | Roles |
|---|---|---|
| a-0 | a | schema, rid, forestdns |
| b-0 | b | naming, infrastructure |
| b-1 | b | pdc, domaindns |

Important: **placement follows declaration order and `count`, not zones.** Zones only decide pod *scheduling* (via `placement`); CNDS does not try to concentrate or balance roles per zone, and does not put a given role in a given zone on its own. To control **where** specific roles live, pin them.

## Choosing placement yourself

A `count: 1` set can **pin** roles with `roles:`: they go to that set's DC, the rest fill in round-robin over the others. A `readOnly` set (RODC) cannot pin.

```yaml
dcs:
  - name: a
    count: 1
    placement:
      nodeSelector: { topology.kubernetes.io/zone: a }
    roles: [pdc, rid]          # pdc and rid forced onto a-0
  - name: b
    count: 2
    placement:
      nodeSelector: { topology.kubernetes.io/zone: b }
```

The operator then **converges** placement toward what you declared, via **graceful transfers** (*Managed* domains).

:::tip[If you want to spread by hand]
The five "cold" roles (schema, naming, infrastructure, domaindns, forestdns) only concern rare operations — leave them automatic. Deliberately place only the **two time-sensitive roles**:

- **`pdc`** on your most **stable, best-connected** DC (primary zone): it is the domain's time and account lockout;
- **`rid`** where you **create the most objects** (users, machines).

Pinning those two and leaving the rest to the round-robin is enough in the vast majority of cases.
:::

## What actually happens during an outage

The key point: **most FSMO roles tolerate an outage of minutes to hours with no visible effect.** Only two are time-sensitive:

- the **PDC Emulator** — time and account lockout; its prolonged loss is the most disruptive (the [domain NTP Service](/en/high-availability/) spreads time across all DCs precisely so you don't depend on one);
- the **RID Master** — and only if a DC exhausts its RID block during the outage.

The other five roles only concern **rare** operations (schema, forest topology, cross-references) that you do not perform continuously. That is why the **transient** loss of a DC, even a role holder, almost never breaks operation: you just transfer the roles when the DC returns, or **seize** them on a survivor if the DC is permanently lost — which CNDS does for you on scale-down. Spreading the roles is a building block of [high availability](/en/high-availability/).

## Formal verification of the handoff

The tricky moment in multi-DC is when a role holder becomes unreachable. **Seizing** the role onto a survivor is tempting — but if the former holder is in fact **alive** (a mere network partition), you end up with **two** holders of the same role: a *split-brain*. The CNDS rule is therefore to **never auto-seize** a role whose holder might still be alive:

- **graceful transfer** when both DCs are reachable (the role moves atomically);
- **seize only from a DEAD holder**, never from a merely partitioned one.

This rule is checked by a **bounded model-checker** (a mini-TLC written in Go, `internal/fsmomodel`): it enumerates **every** reachable state — 3 DCs, 2 roles, each DC `live | partitioned | dead` — and proves the safety invariant "**at most one live holder per role**". Result: **243 reachable states, zero split-brain**. A **negative control** — a variant that also seizes from a partitioned holder — does reach a split-brain state, proving the rule is *load-bearing* and that the checker can see a violation.

![Model-checker counterexample: with "seize only from a dead holder" a single holder remains; the variant that seizes from a partitioned one creates two live holders, a split-brain.](/assets/fsmo-formal-en.svg)

Can such a proof be shown **visually**? The full 243-state graph is not something to read by eye. What is legible — and what the diagram shows — is the **minimal counterexample**: two steps are enough to reveal the split-brain of the wrong rule. That is the useful form of a bounded proof: the invariant, the rule that matters, and the shortest trace that breaks it.

Beyond this bounded Go model (fast, replayed in CI), the same property is proven **unbounded** — for *any* number of DCs — in **TLA+/TLAPS**: the theorem `Spec => []NoSplitBrain`, via an inductive invariant, whose obligations are all discharged by an SMT prover. Everything is auditable: the [TLA+ specification and TLAPS proof](https://github.com/cloudnative-ds/cnds/tree/main/formal/fsmo) (with `check.sh` to replay the TLC model-checking and `prove.sh` for the proof) and the [Go model-checker](https://github.com/cloudnative-ds/cnds/blob/main/internal/fsmomodel/fsmo_model_test.go).
