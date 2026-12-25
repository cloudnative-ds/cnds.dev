---
title: "Naming and AD identity"
---

A single component has **two names**: its **Kubernetes object** name (what `kubectl` shows) and its **Active Directory** identity (what `samba-tool`, replication, Kerberos show). The two are decoupled. This page describes the Kubernetes naming convention, the mechanism that fixes the AD identity, and how to read the correspondence between the two.

## Kubernetes naming convention

All objects derived from a resource carry a name prefixed by the domain:

```
<domain>-<role>-<name>[-<index>]
```

| Role | Resource | Example objects | Cap on `<name>` |
| --- | --- | --- | --- |
| `dc` (*set* name) | `SambaDomain` | `corp-dc-0` (Pod, PVC, Service, Certificate) | set ≤ 13 |
| `fs` | `SambaFileServer` | `corp-fs-files-0` (Pod), `corp-fs-files` (Service) | ≤ 15 |
| `ces` | `SambaCertEnrollment` | `corp-ces-enroll` (Deployment, Service) | ≤ 20 |
| `rad` | `SambaRadius` | `corp-rad-wifi` (Deployment, Service) | ≤ 15 |
| `gmsa` | `SambaGMSA` | `corp-gmsa-sql` (keytab provider Deployment) | ≤ 15 |

For a file server, the share volumes add a stable, collision-proof suffix:
`<domain>-fs-<name>-sh-<slug>`, where `<slug>` = the normalized share name + 6 hash characters (two shares with neighboring names cannot collide).

### The 13-character cap on the domain name

The `SambaDomain` name prefixes all derived objects, and a Kubernetes Service name is a DNS label limited to 63 characters (RFC 1123). In the worst case (`<domain>-ces-<nom 20>` or `<domain>-<set 13>-<index>`), a 13-character domain keeps all derived names under 63 with margin. Admission rejects a longer `metadata.name`:

```
metadata.name must be at most 13 characters: it prefixes every derived object name…
```

This message only appears once the object is otherwise valid: an `x-kubernetes-validations` rule is evaluated after structural validation, so a defect such as a missing `spec.tls` is reported first.

## AD identity: the hostname override

The k8s object name (`corp-fs-files-0`) must **not** become the machine name in the directory. So we explicitly fix the pod's **hostname** (`pod.spec.hostname`) to a stable, readable value (`files`, `dc-0`). Samba derives from it:

- the **machine account** / **NetBIOS** name: `FILES`, `DC-0` (the uppercased hostname, ≤ 15 chars);
- the **dNSHostName**: `files.<zone>`, `dc-0.<zone>`;
- the **Kerberos SPNs**: `host/files`, `cifs/files.<zone>`, etc.

Without this override, the AD identity would take the pod name, which changes at every recreation. The fixed identity is stable and predictable, and the Kerberos SPNs are deterministic: a `cifs/files.<zone>` ticket stays valid from one recreation to the next.

### Safeguards

| Risk | Safeguard |
| --- | --- |
| Two members with the **same hostname** → AD machine account collision | Names capped ≤ 15 and **unique** per resource. |
| Inconsistency **hostname ↔ dNSHostName ↔ SPN ↔ DNS record** → Kerberos failure (`KRB_AP_ERR_*`) | The operator aligns all four: hostname = `<name>`, dNSHostName = `<name>.<zone>`, derived SPNs, A record on the Service address. |
| `spec.hostname` alone **is not resolvable** by other pods via cluster DNS | Not needed here: clients resolve `files.<zone>` via the **Active Directory DNS** (the DC), not the kube DNS. The override serves the AD identity, not kube discovery. |
| **Changing** the hostname of an existing member = new machine account (the old one orphaned) + re-join | The hostname is derived from the **immutable resource name** → stable for life. |

## Reading the k8s ↔ AD correspondence

Since the decoupling, the `.status` publishes the AD projection, to translate the two views without `kubectl exec`.

### Members (`SambaFileServer`)

```console
$ kubectl get sambafileserver files -o jsonpath='{.status.hostname} / {.status.netbiosName}'
files.corp.example.org / FILES
```

| Field | Content |
| --- | --- |
| `status.hostname` | The member's dNSHostName in the AD zone. |
| `status.netbiosName` | The machine account's NetBIOS name. |

### Domain controllers (`SambaDomain`)

Each entry of `status.domainControllers[]` links the **Pod** to the **AD identity** and to the **FSMO roles** it carries:

```console
$ kubectl get sambadomain corp -o jsonpath='{range .status.domainControllers[*]}{.name} → {.netbiosName} / {.hostname}  fsmo={.fsmoRoles}{"\n"}{end}'
corp-dc-0 → DC-0 / dc-0.corp.example.org  fsmo=["schema","infrastructure","rid","pdc","naming","domaindns","forestdns"]
```

| Field | Content |
| --- | --- |
| `name` | The **Pod** name (Kubernetes view). |
| `netbiosName` | The DC's **NetBIOS** name (AD view). |
| `hostname` | The DC's **dNSHostName**. |
| `fsmoRoles` | FSMO roles held — hence "which Pod not to drain carelessly". |

The FSMO roles are **also** reflected as labels on the Pod at every moment, to target `kubectl get pod -l …`.

## DC availability (PodDisruptionBudget)

In **multi-DC**, the operator creates a `PodDisruptionBudget` `maxUnavailable=1` (selector = DC labels): a node drain brings down **only one DC at a time**, the domain stays available. In **single-DC**, **no PDB** is created — it would block any voluntary drain of the only node — and it is deleted if the domain goes back to a single DC. See [SambaDomain](/en/reference/sambadomain/).
