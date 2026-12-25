---
title: "0002 — Multi-DC: full replicas and safe FSMO handoff"
---

**Context.** A single-controller domain has no high availability: losing the DC cuts authentication. Multi-DC adds several controllers that replicate the directory. Active Directory is multi-master for most things, but five operations — seven in Samba, with the two DNS roles — require a **single holder**: the FSMO roles. The real difficulty of multi-DC is not failing over a replica, it is the **safe** handling of these single-master roles when a controller disappears.

**Decision.** A CNDS domain is **N full replicas** — each serves authentication, LDAP, Kerberos and DNS, and replicates the directory. High availability comes from those replicas and from a **controlled FSMO handoff**, never from duplicating the roles (impossible: they are single-master). Topology is **declarative**; role placement and replication are handled by the operator.

## Declarative topology

Controllers are declared as **named sets** (`spec.dcs[]`), each carrying its instance count, placement (zones, affinities…), resources and storage. A single-instance set can **pin** FSMO roles; unpinned roles are distributed **automatically and deterministically** over the writable controllers. A controller's name is stable; the role it holds at a given moment is a **mutable** property, surfaced in status, never encoded in the name.

## Lifecycle

Controllers are added **one at a time**: a new controller becomes ready — and the next one starts — only once its **replication is healthy both ways** and its DNS registration is confirmed. Until the domain has converged, a catching-up controller is **excluded from service** so it does not answer clients with stale data. A removed controller has its FSMO roles **moved before** it is demoted.

## FSMO handoff: no automatic seize

An FSMO role **never** fails over on its own. An automaton cannot reliably tell a **dead** controller from a **partitioned** one (network cut): if it seizes the role of a holder that is actually alive, two controllers each believe they hold it — *split-brain* (two RID masters handing out overlapping RID pools → duplicate SIDs, corruption). CNDS therefore applies:

- **graceful transfer** when the current and the new holder are both reachable (the role moves atomically);
- **seize reserved for a dead holder**, triggered by an **explicit, guarded human action** (the human asserts the controller is permanently lost); the operator then seizes only the roles the dead controller actually held and cleanly purges its traces, both on the directory side **and** the Kubernetes side.

This rule is **formally verified** (bounded model-checker plus an unbounded TLAPS proof of "at most one live holder per role") — see the [FSMO roles](/en/fsmo/) page.

**Bounded exception**: the two DNS roles of a restored domain cannot be *transferred* (a structural `insufficient access` refusal, even though the partition is writable). Seizing is the normal path there and the operator applies it — but **only** on that precise, deterministic error, never on an arbitrary transfer failure (a network cut produces a different error → retry, no seize).

## SYSVOL replication

Samba replicates the LDAP side of GPOs but **not** their file side (SYSVOL): it has no DFS-R. CNDS provides this replication with a **single-authority = PDC emulator** model: **one-way** fan-out to the other controllers — so no conflicts to merge — and the authority follows the PDC role if it moves. The transfer is whole-file, hash-addressed, and **NT ACLs are copied verbatim**. The channel between controllers is **mTLS** (domain certificates). The mechanism is **independent of the management mode**: it covers declarative GPOs, detached mode and out-of-band content.

## Consequences

- A domain's high availability rests on several controllers **plus** networked storage and node remediation — see [High availability](/en/high-availability/).
- Losing a non-sole controller is non-destructive: its roles transfer or are seized, the domain continues. Losing the **last** controller is data loss: a backup is then required.
- Seizing is not automatic: re-moving a role after a permanent failure needs a human action. That is a safety choice, not a limitation.

## Non-goals

- **Automatic FSMO seize**: refused (split-brain).
- **Multi-master SYSVOL** (DFS-R style): unnecessary — the single authority avoids conflicts by construction.
