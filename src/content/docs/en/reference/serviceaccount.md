---
title: "SambaServiceAccount (service account + connection Secret)"
---

`SambaServiceAccount` provisions a **read-only directory account** and a **connection Secret** ready to be consumed by an external service: an **IdP** that federates on the domain (Keycloak, Authentik…), a **RADIUS** server, or any application that performs an LDAP *bind*. This is the primitive that identity federation rests on: Samba AD stays the identity source, a modern IdP stays the token issuer.

It is a thin layer over [`SambaUser`](/en/reference/directory/): the in-DC agent does all the directory writes and the operator reads no Secret.

## Example

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaServiceAccount
metadata:
  name: keycloak-ldap
  namespace: ad
spec:
  domainRef:
    name: corp
  sAMAccountName: svc-keycloak        # RO bind account (immutable)
  # ouRef: {name: services}          # optional: OU to create the account in (otherwise the root OU)
  secretName: keycloak-ldap-federation
  # ldapURL: ldaps://dc.corp.example.org:636   # optional: otherwise ldaps://<realm>:636
  # Kerberos SSO (optional): the account carries the IdP's SPN + a keytab exported to a separate Secret
  # servicePrincipalNames: [HTTP/sso.corp.example.org]
  # keytabSecretName: keycloak-sso-keytab        # "krb5.keytab" key, distinct from the connection Secret
```

For Kerberos/SPNEGO SSO on the IdP side (the browser presents a ticket, the IdP validates it), fill in `servicePrincipalNames` (the IdP's SPN, e.g. `HTTP/sso…`) and `keytabSecretName`: the operator sets the SPN on the account and the in-DC agent exports the keytab (`krb5.keytab` key) into this Secret, distinct from the connection Secret because the agent writes it with delete+create. The IdP then consumes both: the LDAP federation (connection Secret) and the Kerberos keytab.

## The connection Secret

The operator writes `spec.secretName` once (generated password, stable) and never reads it back; it also serves as the account's password source (the managed `SambaUser` points at it).

| Key | Contents |
|---|---|
| `url` | LDAP(S) URL of the domain (`ldaps://<realm>:636` by default) |
| `bindUser` | bind UPN, `<account>@<lowercase realm>` |
| `bindDN` | bind DN, `CN=<account>,OU=<rootOU, default cnds>,<baseDN>` (CNDS accounts live under the root OU, not `CN=Users`) |
| `bindPassword` | generated password |
| `baseDN` | search base, `DC=…` derived from the realm |
| `realm` | Kerberos realm (uppercase) |

On the IdP side: LDAP user federation pointed at `url` and `baseDN`, *bind* with `bindUser`/`bindDN` and `bindPassword`. The CA for LDAPS is referenced separately (CA already published, [`SambaTrustedCA`](/en/reference/trustedca/) or PKI endpoint).

## Security

- Read-only account (no privileged group); the Secret contains a *bind* password — same risk scope as a classic AD service account, never any write right.
- The operator **creates** the Secret (`create` right) and never **reads** it; the in-DC agent applies the password.
- `deletionPolicy: Orphan` keeps the AD account if the CR is deleted (defaults to `Delete`).

## Status

| Field | Description |
|---|---|
| `dn` | DN of the account created in the directory. |
| `objectGUID` | GUID of the account (stable identity, independent of the name). |
| `secretRef` | Name of the connection Secret written. |
| `conditions` | `Ready` when the account and the Secret(s) are provisioned. |

## Rendering the output for a consumer

To render this output in the format expected by Crossplane (Keycloak `UserFederation` CR) or a script (generic facts Secret), without the operator applying or touching the IdP, use [`SambaFederation`](/en/reference/federation/), which consumes this `SambaServiceAccount`.
