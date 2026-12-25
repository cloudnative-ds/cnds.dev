---
title: "SambaUser"
---

`SambaUser` creates a domain **user** — a person **or** a service account. The example below is a service account (`svc-sql`, with SPN and keytab); for a **human user**, use the same fields without `servicePrincipalNames` or `keytab`. `Managed` mode.

## Example

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaUser
metadata:
  name: svc-sql
  namespace: ad
spec:
  domainRef:
    name: corp
  sAMAccountName: svc-sql
  ouRef:                 # optional
    name: services
  passwordSecretRef:
    name: svc-sql-pw
    key: password
  servicePrincipalNames: ["MSSQLSvc/sql.corp.example.org:1433"]
  displayName: SQL Service
  description: Service account
  mail: svc-sql@corp.example.org
  flags:
    passwordNeverExpires: true
  keytab:
    secretName: svc-sql-keytab
  deletionPolicy: Delete
```

## `spec` fields

| Field | Default | Description |
| --- | --- | --- |
| `domainRef.name` | — | The served `SambaDomain` (same namespace). |
| `sAMAccountName` | — | The account's logon name. **Immutable.** |
| `ouRef.name` | root OU | `SambaOrganizationalUnit` to place the account in. Changing it moves the account. |
| `passwordSecretRef` | — | `{name, key}` of the Secret holding the password (see [Password](#password)). |
| `servicePrincipalNames[]` | — | The account's SPNs. List present = **enforced**; absent = untouched. |
| `keytab.secretName` | — | If set, the agent exports a Kerberos keytab of the account (principal **and** SPNs) to this Secret (key `krb5.keytab`) — the mechanism [`SambaServiceAccount`](/en/reference/serviceaccount/) uses. |
| `flags` | — | Managed account bits (see [Flags](#flags)). |
| `delegation` | — | Constrained Kerberos / RBCD delegation (see [Delegation](#delegation)). |
| `displayName`, `description`, `mail` | — | Attributes restored if declared. |
| `deletionPolicy` | `Delete` | `Delete` removes the account; `Orphan` leaves it. |

The account is created **enabled** (`userAccountControl 512`), under the given OU.

## Password

The password is read from `passwordSecretRef`, applied at creation and then **only when the Secret value changes** (`pwdLastSet` does not move on loops with no change). To change or reset it, update the Secret value: that is the **only** trigger — there is no cleartext password field in the resource. Missing Secret or key → `Ready=False`, reason `SecretNotFound`. The value never appears in a log, Event or status; `status.passwordHash` is a one-way HMAC fingerprint, not reversible outside the DC's volume.

<a id="flags"></a>

## Flags (`flags`)

If the block is present, managed bits are enforced and the other `userAccountControl` bits are preserved:

| Flag | Effect |
| --- | --- |
| `disabled` | Disables the account. |
| `passwordNeverExpires` | The password never expires. |
| `smartcardRequired` | Requires **smart-card logon** (`UF_SMARTCARD_REQUIRED`). Consistent with the PKINIT/smartcard templates of [`SambaCertEnrollment`](/en/reference/cert-enrollment/); under the Hardened profile (NTLM disabled), it makes certificate logon effectively mandatory. |
| `mustChangePassword` | Forces a **change at next logon** (`pwdLastSet=0`). Applied when the operator (re)writes the password; the user's own change never re-forces it. Mutually exclusive with `passwordNeverExpires`. |
| `accountExpires` | Account **expiry** instant (RFC3339), e.g. `2027-06-01T00:00:00Z`. Absent = never expires. For contractor/temporary accounts. |

<a id="delegation"></a>

## Kerberos delegation (`delegation`)

A service account can be allowed to **impersonate a user** to another service (constrained Kerberos delegation). The `delegation` block enforces exactly the declared state; the agent applies it via `samba-tool delegation`.

```yaml
spec:
  # …
  servicePrincipalNames:
    - http/web.corp.example.org
  delegation:
    allowedToDelegateTo:           # constrained delegation (KCD, S4U2Proxy)
      - cifs/fs.corp.example.org
    protocolTransition: false      # true = S4U2Self (protocol transition)
    allowedToActOnBehalfOf:        # resource-based delegation (RBCD)
      - app-backend$
```

| Field | AD attribute | Role |
| --- | --- | --- |
| `allowedToDelegateTo[]` | `msDS-AllowedToDelegateTo` | SPNs of services this account may delegate to (**constrained / KCD**, S4U2Proxy). List managed exactly. Kerberos only unless `protocolTransition`. |
| `protocolTransition` | `UF_TRUSTED_TO_AUTHENTICATE_FOR_DELEGATION` | Allows **S4U2Self** (protocol transition). Without it, constrained delegation stays Kerberos-only. |
| `allowedToActOnBehalfOf[]` | `msDS-AllowedToActOnBehalfOfOtherIdentity` | Accounts (by `sAMAccountName`, trailing `$` for a machine) allowed to delegate **to** this account (**RBCD**) — configured on the resource, with no privilege on the front-end. |

**Unconstrained** delegation (`UF_TRUSTED_FOR_DELEGATION`) is **not exposed**: it is a standing invitation to impersonate anyone.

:::note[Verify]
On the DC: `samba-tool delegation show <account>` shows all three attributes (`UF_TRUSTED_FOR_DELEGATION` must stay `False`).
:::

## `status`

| Field | Description |
| --- | --- |
| `objectGUID` | The account's AD GUID — stable identity, never the name. |
| `dn` | The account's full DN. |
| `passwordHash` | HMAC fingerprint of the applied password (never the value). |
| `conditions[]` | `Ready` and its reason (`SecretNotFound`, `DomainDetached`…). |

See also the [common rules](/en/reference/directory/#common-rules).
