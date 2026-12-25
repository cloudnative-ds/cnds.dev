---
title: "SambaPasswordPolicy"
---

`SambaPasswordPolicy` creates a **Password Settings Object (PSO)**: a **per-user or per-group** password and lockout policy that **overrides** the domain default ([`SambaDomain.spec.passwordPolicy`](/en/reference/sambadomain/#password-policy)). `Managed` mode.

## Example

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaPasswordPolicy
metadata:
  name: admins-strict
  namespace: ad
spec:
  domainRef:
    name: corp
  precedence: 10
  policy:
    minLength: 20
    complexity: true
    maxAgeDays: 30
    lockoutThreshold: 3
  appliesTo:
    - kind: SambaGroup
      name: admins
    - kind: SambaUser
      name: alice
  deletionPolicy: Delete
```

## `spec` fields

| Field | Default | Description |
| --- | --- | --- |
| `domainRef.name` | — | The served `SambaDomain` (same namespace). |
| `precedence` | — | Priority: when several PSOs (or a PSO and the domain default) apply to the same account, the one with the **lowest precedence** wins. |
| `policy` | — | The same fields as [`SambaDomain.spec.passwordPolicy`](/en/reference/sambadomain/#password-policy) (`minLength`, `complexity`, `maxAgeDays`, `minAgeDays`, `historyLength`, `lockoutThreshold`, `lockoutDurationMinutes`, `lockoutResetMinutes`). An unset field takes the domain's **current value** at creation (a PSO always carries concrete values, no dynamic inheritance). |
| `appliesTo[]` | — | `{kind, name}` refs (`SambaUser`/`SambaGroup`, same namespace/domain) governed. **At least one.** The set is **enforced**: a target bound out-of-band is unbound. The PSO waits for a ref to be `Ready`. |
| `deletionPolicy` | `Delete` | `Delete` removes the PSO; `Orphan` leaves it. |

## Behavior

The agent (**PDC** only) applies it via `samba-tool domain passwordsettings pso`: it reads the current state and writes only the differences (no needless write on each loop). In `Detached` mode the resource stays `Ready=False` (reason `DomainDetached`). See the [common rules](/en/reference/directory/#common-rules).

## `status`

| Field | Description |
| --- | --- |
| `appliedTo[]` | The accounts actually bound to the PSO. |
| `conditions[]` | `Ready` and its reason (`ReferenceNotReady`, `DomainDetached`…). |
