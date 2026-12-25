---
title: "Lifecycle & upgrades"
---

The operator evolves a **live** domain: Samba version, AD functional level, adding and removing controllers (DCs), security profile, and teardown. These operations are **declarative** — you edit the `SambaDomain` — except evicting a dead DC and teardown, described below.

## How changes apply

The operator manages each DC as a dedicated Pod with its PVC and its Service, so it can steer each controller individually. Three mechanisms govern the operations that follow:

- **The operator runs no command inside a DC and holds no AD credential.** It observes each DC through a read-only HTTP API served by the in-pod agent, and triggers destructive directory actions by setting annotations that the agent reacts to. See the [Security model](/en/security/).
- **A DC restart has a single trigger.** The pod carries a `cnds.dev/spec-hash` annotation that summarizes its configuration (pod spec, `smb.conf`, TLS certificate revision). When a field that feeds this hash changes — image, security profile, claimed functional level, certificate renewal — the operator deletes and recreates the pod (same name, same PVC, same AD identity). The volume persists: the DC restarts without reprovision or rejoin.
- **A single DC is processed at a time.** The reconciliation loop walks the DCs in order and stops at the first one that is not `Ready`. A restart-based upgrade is therefore a sequential rolling: the next DC is touched only once the previous one is back to ready — and, for a joined DC, replication has converged. A multi-DC domain stays served during the operation; a single-DC domain has an outage for the duration of the restart.

:::tip[Pin images by digest]
Reference `spec.image` by digest (`…@sha256:…`), not by a mutable tag: the digest guarantees that a rolling applies the intended image and that a restart does not pull a different image.
:::

## Upgrade the Samba version

The Samba version is a property of the DC image; there is no separate "version" field. Change the image to upgrade Samba:

```bash
kubectl patch sambadomain corp --type=merge \
  -p '{"spec":{"image":"icr.example.org/cnds/dc@sha256:<new-digest>"}}'
```

- `spec.image` feeds the `spec-hash`: each DC is recreated with the new image, one by one (the next one waits for the previous one to be `Ready`). The PVC persists, the DC restarts on its existing database.
- **Multi-DC**: sequential rolling, the domain stays served by the survivors via the `corp` Service. **Single-DC**: brief outage.
- The effective version of each DC is exposed by the in-pod agent (`/status` API, `sambaVersion` field); it does not appear in `status.domainControllers[]`.

### Version-skip guardrail

At startup, Samba upgrades its database **irreversibly**. The agent therefore guards each DC before launching the daemon: it compares the binary version with the one the volume last ran (a marker on the PVC) and refuses to start on:

- a **skip of at least two releases** (e.g. `4.20` → `4.22`);
- a **major version bump** (e.g. `4.x` → `5.x`);
- a **downgrade** (database not backward-compatible).

A **patch** (`4.21.3` → `4.21.7`) or **one release up** (`4.20` → `4.21`) pass — that is the normal rolling. When it is blocked, the DC stays `Ready=False` with the reason (database vs binary).

Two options:

- **Go up one release at a time**: `4.20` → `4.21` → `4.22`.
- **For a deliberate large skip**, after reading the release notes of every version crossed, force it with an annotation:
  ```bash
  kubectl annotate sambadomain corp cnds.dev/allow-version-skip=true
  ```
  Remove it once the bump is done. Without forcing, the method Samba recommends for a major skip is to **add a DC on the target version then demote the old one** ([scale up](#add-domain-controllers-scale-up) / [scale down](#remove-domain-controllers-scale-down)).

The version bump and the functional-level raise are independent: an image upgrade is not blocked by the functional level. Check replication (`status.domainControllers[].reachable`, `Ready` condition) between steps.

## Raise the functional level

`spec.functionalLevel` ∈ `2008_R2` · `2012` · `2012_R2` · `2016` (empty = samba-tool default, `2008_R2`). It is used at creation and when raising an existing domain. AD cannot lower a level: only raising is possible.

### At creation

`samba-tool domain provision` only accepts certain levels (`2008_R2` or `2016`). The operator provisions at the nearest provisionable level, then, if the target is `2012`/`2012_R2`, raises the domain to it. You get the requested level with no manual work.

### Raise an existing domain

```bash
kubectl patch sambadomain corp --type=merge -p '{"spec":{"functionalLevel":"2016"}}'
```

The operator orchestrates, in this order:

1. **Claim by rolling** — each DC gets its `smb.conf` re-rendered with `ad dc functional level = <target>`; since it is in the `spec-hash`, the DCs restart one by one to announce the target.
2. **"Lowest DC ≥ target" barrier** — the agent of the schema master reads the actual level from the directory (`samba-tool domain level show`, which reports the level of the lowest DC) and only starts the raise when all DCs announce at least the target. A DC not yet rolled blocks the raise.
3. **Online raise** — on the schema master only, three idempotent steps:
   ```
   samba-tool domain schemaupgrade --schema=2019
   samba-tool domain functionalprep --function-level=<target>
   samba-tool domain level raise --domain-level=<target> --forest-level=<target>
   ```
   The domain and the forest are raised together. This is an online directory operation, with no restart: only the step-1 claim restarted the DCs.

### Tracking

| Element | Meaning |
| --- | --- |
| `status.functionalLevel` | Current level read from the directory. Rises toward `spec.functionalLevel` once all DCs are rolled. |
| `RaisingFunctionalLevel` condition | `True`/`Raising` during the raise; `False`/`AtTarget` once reached; `False`/`DowngradeRejected` if a lower level is requested. |

:::caution[The raise is irreversible]
AD does not go back down a functional level. Requesting a level lower than the current one is refused (`RaisingFunctionalLevel = DowngradeRejected`) without attempting anything.

As long as `RaisingFunctionalLevel = True`, the operator suspends eviction of a dead DC and graceful scale-down: removing a DC during the rolling would lower the floor. Also do not delete a DC pod by hand during a raise. Everything resumes once the target is reached.
:::

## Add domain controllers (scale up)

Multi-DC is declared via `spec.dcs[]`, a list of DC sets (`DCSet`). An empty `spec.dcs` = one default DC named `dc` (`rdc` for a restored domain). Total capped at **7 DCs** across all sets.

For high availability, plan for at least 2 DCs: a `PodDisruptionBudget` (`<domain>-dc-pdb`, `maxUnavailable=1`, set as soon as the domain is multi-DC) guarantees that a single DC is unavailable at a time, so the domain stays served during a rolling or a node failure. A single-DC domain has no HA.

```yaml
spec:
  dcs:
    - name: dc                 # DNS label, ≤13 chars (the NetBIOS is <NAME>-<n> in uppercase)
      count: 2                 # 2 DCs in this set: dc-0, dc-1
      placement:               # optional: nodeSelector/affinity/tolerations/topologySpread/networks
        topologySpreadConstraints: [...]
    - name: edge
      count: 1
      roles: [pdc, rid]        # pin FSMO roles — count==1 set only
      storage:
        storageClassName: fast-block
        size: 4Gi
```

To scale up: increase a set's `count`, or add a `DCSet`.

- **Sequential join** — the root DC (global index 0) provisions; each additional DC joins the domain once the previous one is ready. The new pod resolves DNS via the root DC (seed), then the agent does a Kerberos join (`kinit Administrator@REALM`, the `Hardened` profile forbidding NTLM, then `samba-tool domain join … --use-kerberos=required`). The admin password stays in the pod.
- **DNS** — the join first registers the pod IP; the agent replaces it with the Service address (`net ads dns register`), which is stable, as at provision.
- **Replication barrier** — a joined DC carries a *readiness gate* `cnds.dev/replicated`: it stays out of the round-robin Service as long as `samba-tool drs showrepl` has not converged (condition `Ready=False`/`ReplicationConverging`). A DC catching up receives no traffic.
- **Additive, zero outage** — existing DCs are not touched; the domain stays served.

### FSMO roles

The seven placeable roles are `schema`, `naming`, `pdc`, `rid`, `infrastructure`, `domaindns`, `forestdns`. By default they are distributed deterministically across the DCs; `spec.dcs[].roles[]` pins a role on the local-0 DC of a set (`count==1` set required). Each agent computes the same plan and pulls toward itself the roles that belong to it via `samba-tool fsmo transfer` (the two DNS roles switch to `fsmo seize --force` when a transfer hits `LDAP_INSUFFICIENT_ACCESS`). Convergence is replayed every minute.

FSMO placement by transfer requires directory access: it only runs on DCs in `Managed` mode. In `Detached`, the operator does not touch the roles.

`status.domainControllers[]` gives, per DC: `name` (the Pod), `hostname` (dNSHostName), `netbiosName`, `ready`, `provisioned`, `address`, `fsmoRoles` (read live), `reachable`. The pods also carry labels `fsmo.cnds.dev/<role>=true`. See [Naming and AD identity](/en/naming-identity/).

**Validation** (refusal with `Ready=False`): duplicate set names, role pinned on a `count>1` set, role pinned twice, unknown role, total > 7.

## Remove domain controllers (scale down)

There is never any auto-demotion: `samba-tool domain demote` requires Domain-Admin rights that the pod's machine account does not have, and no admin credential is delivered to the DCs. Two paths:

### Graceful scale-down (declarative)

Lower a set's `count` or remove a `DCSet`. The operator processes one surplus DC at a time:

1. **Transfer of the FSMO roles** to a survivor while the outgoing DC is still alive (graceful). The domain shows `Ready=False`/`ScalingDown` as long as the outgoing DC holds a role.
2. Once the DC is role-free, the operator moves it to the eviction flow (it sets the annotations below itself); a survivor cleans up its AD metadata locally against `sam.ldb` — the only mechanism that requires neither an admin credential nor elevated authentication.

### Evicting a dead DC (annotation, manual)

To remove a DC that will not come back (lost node, destroyed volume), **first** reduce the set/`count` so that this DC is no longer desired (otherwise the loop recreates it), then set both annotations on the `SambaDomain`:

```bash
kubectl annotate sambadomain corp \
  cnds.dev/evict-dc=corp-dc-2 \
  cnds.dev/evict-confirm=yes-i-really-mean-it
```

- **Guardrails**: the operator acts only if `evict-confirm` is exactly `yes-i-really-mean-it` and the target is no longer a desired DC. It first deletes the target pod (so that a live DC does not re-replicate its server object), then proceeds.
- **On the survivor side**: only the agent of DC `-0` acts, and it refuses to evict itself. It also refuses to evict a name whose set is not declared in `spec.dcs`: since `remove-other-dead-server` is destructive, a foreign name or a typo cannot target a hand-joined DC or another domain. It seizes the dead DC's FSMO roles, runs `samba-tool domain demote --remove-other-dead-server=<NETBIOS> -H sam.ldb`, and verifies that the server object has disappeared before reporting the eviction (a dead DC still alive re-replicates its object → retry).
    - To remove an entire set, keep it declared in `spec.dcs` (even if you lower its `count`) until its last member is evicted; only remove the entry afterward.
- The operator then deletes the target's Pod, PVC and Service, removes it from the status, clears the annotations and emits a `DCEvicted` Event.

:::caution[The root DC is not evicted]
Evicting the root DC (`…-0`, the one that provisioned) is not supported in this version. Remove higher-index DCs.
:::

## Change the security profile

`spec.security.profile` (`Hardened` by default, or `Compatible`) and `spec.security.overrides` (raw `smb.conf` `[global]` parameters on top of the profile). See the [Security model](/en/security/) and [SambaDomain](/en/reference/sambadomain/#security-profile) for the parameter details.

- A profile or override change re-renders the `smb.conf` → `spec-hash` → DC restart (rolling in multi-DC). This is not a hot reload.
- An override that contradicts `Hardened` is applied, but raises the `SecurityProfileWeakened` condition (message = the weakened parameters) and a `Warning` Event.
- A parameter managed by the operator (realm, netbios, server role, TLS paths, `dns update command`, drsuapi port…) cannot be overridden: the domain goes `Ready=False`/`InvalidConfiguration` until corrected.

## Availability (multi-DC)

- **PodDisruptionBudget** `<domain>-dc-pdb`, `maxUnavailable=1` — created only in multi-DC; a node drain takes down only one DC at a time. It protects node evictions, not the restarts the operator triggers itself. Absent (and deleted) in single-DC.
- **Default anti-affinity**: for a `count>1` set without its own `placement.affinity`, the operator adds a soft (preferred) anti-affinity on `kubernetes.io/hostname`, to spread the replicas across nodes. As soon as the set sets its own `placement.affinity`, that one takes precedence.
- **Domain Service**: the `corp` Service round-robins over the ready DCs; `status.dns.nameservers` points the clients to them.
- **`DNSRegistered`** is a condition separate from `Ready`: a DNS registration issue is visible without removing an otherwise functional DC from the Service.

## Hibernation

Hibernation frees the compute of a domain or a component while keeping its state on disk — like CloudNativePG hibernation. You pause a deployment (overnight, weekends, a demo environment) without destroying or reprovisioning it: on wake-up it restarts from its existing volumes, with no restore and no rejoin.

### Whole domain

`spec.hibernation` on the `SambaDomain` is an **all-or-nothing** boolean: it hibernates every controller of the domain at once (not "some DCs up, some paused").

```yaml
spec:
  hibernation: true
```

When it turns `true`, the operator:

- deletes the **pods** of all DCs;
- keeps their **PVCs**, **Services** and TLS **certificates**;
- clears `status.domainControllers` and sets the `Hibernated = True` condition; the domain goes `Ready = False`/`Hibernated`.

Set `spec.hibernation` back to `false` (or drop the field) to wake the domain: each DC is recreated with the same name, PVC and AD identity, and restarts on its existing database — exactly like a `spec-hash` restart, with no reprovision or rejoin. In multi-DC the DCs come back in order; the sequential join does not replay, since the volumes are already joined.

Domain hibernation does not cascade to the member components (SambaFileServer, SambaRadius…): hibernate those separately if needed.

### Member component

Every pod-backed component carries the same `spec.hibernation` field: `SambaFileServer`, `SambaRadius`, `SambaCertEnrollment`, `UpdateServer`, and the gateway of a `SambaFederation`.

```yaml
spec:
  hibernation: true
```

- **Deployment-backed components** (RADIUS, enrollment, update server, federation gateway): the operator **scales the replicas to zero**. The Deployment, Service and configuration stay.
- **SambaFileServer** (a dedicated pod, like a DC): the operator **deletes the pod** and **keeps the share PVCs**. On wake-up the pod is recreated on its volumes.

In both cases the `Hibernated` condition reflects the state (`True` while paused, `False`/`Running` while serving) and setting `spec.hibernation` back to `false` wakes the component.

An RODC site (`SambaDomainRO`) also carries `spec.hibernation`: like a domain, its RODC pods are deleted and their PVCs, Services and certificates kept (the materialized join credential is dropped). The site restarts from its volumes on wake-up, with no rejoin.

## Teardown

Each CNDS resource carries the `cnds.dev/finalizer` finalizer. When a `SambaDomain` is deleted, the operator deletes the DCs' Pods, Services, ConfigMaps, certificates and TLS Secrets. The PVC and the admin Secret are deleted only if `reclaimPolicy: Delete`; otherwise they survive ([`Retain`](/en/reference/sambadomain/)).

Order to follow:

1. **Delete the CNDS CRs while the operator is still running**, so that the finalizers execute: first the directory and feature objects, then the domains.
   ```bash
   kubectl -n <ns> delete sambafileservers,sambadomainbackups,sambatrustedcas,\
     sambagrouppolicies,sambausers,sambagroups,sambaorganizationalunits,sambadnsrecords --all
   kubectl -n <ns> delete sambadomains --all
   ```
2. `helm uninstall cnds -n cnds-system`.
3. Delete the namespaces.

Helm only updates the CRDs on the first install; on upgrade, it does not touch them. After a schema change, apply them explicitly: `kubectl apply --server-side -f charts/cnds/crds/`.

### Escape hatch: strip-finalizers

Uninstalling the operator while CRs still exist would wedge the deletion of the namespaces, since the finalizers are cleared by the agent or operator being removed — hence step 1, deleting the CRs while the operator is running. If a deletion stays wedged despite this, the `/manager strip-finalizers` subcommand removes all `cnds.dev/*` finalizers from every CNDS CR in the watched namespaces, in *last-write-wins*.

This is a manual escape hatch, to run knowingly as a last resort: it is not wired as a Helm `pre-delete` hook.

:::danger[Teardown destroys the AD]
It destroys the domain, and the volumes if `reclaimPolicy: Delete`. **Back up first** ([SambaDomainBackup](/en/reference/backup/)). Teardown is an explicit deletion of the CRs then the finalizers, in the order above.
:::

## What triggers what

| Change | Effect | Outage? |
| --- | --- | --- |
| `spec.image` | Recreation of the DC pods, one by one | Multi-DC: no · Single-DC: brief |
| `spec.functionalLevel` (raise) | Claim rolling then online raise | Rolling (per DC) |
| `spec.functionalLevel` (lower) | Refused (`DowngradeRejected`), no-op | — |
| `spec.dcs[].count` ↑ / new set | Additive join, replication then entry into service | No |
| `spec.dcs[].count` ↓ / set removed | FSMO transfer then graceful removal, one DC at a time | No |
| Annotations `evict-dc` + `evict-confirm` | Eviction of a dead DC (FSMO seize + remove-dead-server) | No |
| `spec.security.*` | Recreation of the DC pods (rolling) | Multi-DC: no · Single-DC: brief |
| `spec.hibernation` (domain or component) | Pods deleted / replicas to zero; PVCs, Services and config kept | Yes, intended pause (wake by dropping the field) |
| Deletion of the `SambaDomain` | Finalizer: cleanup; PVC/Secret per `reclaimPolicy` | Terminal |

## Troubleshooting: a DC does not start

The domain publishes its state in its status — start there:

```
kubectl -n ad describe sambadomain corp
```

- **`status.health` / `healthMessage`** and **`status.domainControllers[]`** (`ready`, `reachable`, `provisioned`) give the per-DC state.
- The **`Ready`** condition carries the reason for the block, for example: `WaitingForPod`, `WaitingForCertificate` (cert-manager has not issued the LDAPS certificate), `AdminSecretMissing`, `InvalidConfiguration`, or **`DataLoss`** (the last DC's volume disappeared → [restore a backup](/en/reference/backup/#restauration)).

Depending on the symptom:

- **Pod stuck in `Init` / `CrashLoopBackOff`**: an init container fails — `kubectl -n ad describe pod <dc>` (events) and `kubectl -n ad logs <dc> -c <init>`. A failed KDC certificate enrollment is also surfaced on the domain's `KDCCertificate` condition.
- **The DC refuses to start after an `spec.image` change** with a version message: this is the [version-skip guardrail](#version-skip-guardrail). Go up one release at a time, or force with `allow-version-skip`.
- **The DC refuses to start after a restore** with a *functional level* message: the restored database is at a level higher than `spec.functionalLevel`; align `spec.functionalLevel` with that of the backup.
- **Single-DC with `DataLoss`** and no backup: the volume is lost; the operator never reprovisions — a restore is required.
