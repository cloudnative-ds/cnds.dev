---
title: "Directory objects"
---

In `management: Managed` mode, the directory objects — OUs, users, groups, DNS records, password policies — are declared as Kubernetes resources, in the namespace of their `SambaDomain`. The DC pod's agent applies them in the directory; see [Security model](/en/security/).

For a `Detached` domain, these resources are not applied: they stay `Ready=False`, reason `DomainDetached`. They can be deleted at any time without modifying the directory.

## Common rules

| Rule | Behavior |
| --- | --- |
| Scope | Every managed object lives under the root OU `OU=<spec.directory.rootOU>` (default `cnds`), created as needed. Nothing outside is ever modified. |
| Ownership | An object is located by its `objectGUID` (`status.objectGUID`), never by its name. |
| Existing object | If an object with the same name already exists, the resource goes `Ready=False`, reason `AlreadyExists`, and the object is not touched. The annotation `cnds.dev/adopt: "true"` lets you take it over. |
| Drift | Only the attributes **declared** in the resource are restored, every `CNDS_DIRECTORY_RESYNC` (60 s by default). The other attributes, changed by hand, are not touched. |
| Object deleted by hand | It is recreated on the next loop, with a new `objectGUID`. |
| Deletion | `deletionPolicy: Delete` (default) deletes the AD object; `Orphan` leaves it in place. |
| Domain deleted | The resources remain deletable: their finalizer is released without touching the directory. |

## SambaDomain: directory policy

| Field | Default | Description |
| --- | --- | --- |
| `spec.directory.rootOU` | `cnds` | OU, under the domain root, where all managed objects live. |
| `spec.directory.machineAccountQuota` | *(domain: 0 at creation)* | Value of `ms-DS-MachineAccountQuota`: how many machine accounts an ordinary user can create. Applied only at the creation of a new domain. |
| `spec.directory.defaultComputerOURef` | *(not set)* | Redirects machine accounts joined **without an explicit OU** (Windows join, `net ads join` without `createcomputer=`) to the referenced `SambaOrganizationalUnit`, instead of `CN=Computers`. |

### Machine account placement (`defaultComputerOURef`)

A `SambaGroupPolicy` can only be linked to an **OU** (or to the root), never to the built-in
container `CN=Computers`. Yet a machine joined to the domain without a target OU lands there by default: the
GPOs linked to an OU then never reach it.

`defaultComputerOURef` fixes this by repointing the domain's well-known "Computers" object (the target
of Active Directory's `redircmp`) to the chosen OU. From then on, any machine joined without an explicit OU
is created in that OU and receives the GPOs linked to it.

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaOrganizationalUnit
metadata:
  name: workstations
spec:
  domainRef:
    name: corp
  name: Workstations
---
apiVersion: cnds.dev/v1alpha1
kind: SambaDomain
metadata:
  name: corp
spec:
  directory:
    defaultComputerOURef:  # new machines land here
      name: workstations
```

- The OU must be **Ready**. Applied by the PDC holder, **Managed** domains only.
- Members joined by CNDS (SambaFileServer, RADIUS) keep their own OU (`OU=machines`),
  because they specify `createcomputer=` at join — they are not affected.
- **Acts only if the field is set**: removing the field **does not restore** `CN=Computers`
  (same caution as `machineAccountQuota`: an existing domain is never silently modified);
  machines already present in `CN=Computers` are not moved — only the **new**
  joins are redirected.
