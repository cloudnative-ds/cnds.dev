---
title: "SambaOrganizationalUnit"
---

An **organizational unit** (OU) arranges the domain's objects into a tree. A user or group is **placed in an OU** via its `ouRef` field; without one, they fall under the root OU (`spec.directory.rootOU`, `cnds` by default). `Managed` mode.

## Example

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaOrganizationalUnit
metadata:
  name: services
  namespace: ad
spec:
  domainRef:
    name: corp
  name: services
  parentRef:            # optional: parent OU
    name: infra
  description: Service accounts
  deletionPolicy: Delete
```

Resulting DN: `OU=services,OU=infra,OU=cnds,DC=corp,DC=example,DC=org`.

## `spec` fields

| Field | Default | Description |
| --- | --- | --- |
| `domainRef.name` | — | The served `SambaDomain` (same namespace). |
| `name` | — | OU name (`ou`). **Immutable.** |
| `parentRef.name` | root OU | Parent `SambaOrganizationalUnit`. Absent = directly under the root OU. **Immutable.** |
| `description` | — | OU description (restored if declared). |
| `deletionPolicy` | `Delete` | `Delete` removes the OU; `Orphan` leaves it. |

## Behavior

A **non-empty** OU is **never deleted**: the resource goes `Ready=False`, reason `DeletionBlocked`, until it is empty (delete the objects it contains first). See the [common rules](/en/reference/directory/#common-rules).

## `status`

| Field | Description |
| --- | --- |
| `objectGUID` | The OU's AD GUID — how the resource finds its object, never by name. |
| `dn` | The OU's full DN. |
| `conditions[]` | `Ready` and its reason (`DeletionBlocked`, `DomainDetached`…). |
