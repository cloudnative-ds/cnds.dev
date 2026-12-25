---
title: "SambaGroup"
---

`SambaGroup` creates a domain **group** (security group, scope `Global`, `DomainLocal` or `Universal`), manages its **member list** (managed users and groups), and can make the group a **member of built-in groups** (administration delegation) via `memberOf`. `Managed` mode.

## Example

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaGroup
metadata:
  name: engineers
  namespace: ad
spec:
  domainRef:
    name: corp
  name: engineers
  scope: Global
  ouRef:                 # optional
    name: services
  description: Engineering team
  members:
    - kind: SambaUser
      name: alice
    - kind: SambaGroup
      name: interns
  deletionPolicy: Delete
```

## `spec` fields

| Field | Default | Description |
| --- | --- | --- |
| `domainRef.name` | — | The served `SambaDomain` (same namespace). |
| `name` | — | The group's `sAMAccountName`. **Immutable.** |
| `scope` | `Global` | AD scope: `Global`, `DomainLocal` or `Universal`. **Immutable.** |
| `ouRef.name` | root OU | `SambaOrganizationalUnit` to place the group in. Changing it moves the group. |
| `description` | — | Description (restored if declared). |
| `members[]` | — | `{kind, name}` members (`SambaUser` or `SambaGroup`), same namespace/domain. The list is **enforced**: a member added by hand is removed. A member that is not `Ready` keeps the group `Ready=False` (reason `ReferenceNotReady`). |
| `memberOf[]` | — | **Built-in** groups this group joins (admin delegation). See below. |
| `deletionPolicy` | `Delete` | `Delete` removes the group; `Orphan` leaves it. |

## Delegation to built-in groups (`memberOf`)

`memberOf` makes this group a **member of built-in groups** (e.g. `Domain Admins`, `Backup Operators`). Each targeted built-in must appear in the domain allowlist [`spec.directory.allowedBuiltinGroups`](/en/reference/sambadomain/#delegation-to-built-in-groups); otherwise the group stays `Ready=False`. The operator manages **only** this group's membership in the built-in (it adds or removes its DN), never the built-in's other members or ACLs. To delegate admin, put users in this group (`members`) and the group in `Domain Admins`.

:::caution[Administration delegation]
Making a group a member of `Domain Admins` (or any other protected group) is a Tier-0 delegation. Grants and revocations are traced by the `BuiltinMembershipGranted` and `BuiltinMembershipRevoked` Events. The member object inherits `adminCount=1` (SDProp): normal AD behavior.
:::

## `status`

| Field | Description |
| --- | --- |
| `objectGUID` | The group's AD GUID — stable identity, never the name. |
| `dn` | The group's full DN. |
| `conditions[]` | `Ready` and its reason (`ReferenceNotReady`, `BuiltinGroupNotAllowed`, `DomainDetached`…). |

See also the [common rules](/en/reference/directory/#common-rules).
