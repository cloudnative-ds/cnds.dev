---
title: "SambaGMSA (managed service accounts)"
---

`SambaGMSA` declares a **Group Managed Service Account**: a shared AD service identity whose password the DC rotates automatically (derived from the KDS root key). Authorized principals retrieve the current password over LDAP. **Managed** domain.

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaGMSA
metadata:
  name: websvc
  namespace: ad
spec:
  domainRef:
    name: corp
  dnsHostName: websvc.corp.example.org    # optional (defaults to <name>.<zone>)
  allowedViewers: [k8s-linux-nodes, Administrator]   # who can retrieve the password
  passwordIntervalDays: 30
```

## Who consumes a gMSA

- **Linux services and containers**: they retrieve the rotating password, derive a **keytab** from it, and authenticate as this shared account over Kerberos. Several pods share one AD identity without a static secret, with automatic rotation. (This is Microsoft's supported model for SQL Server on Linux.)
- **Windows containers**: through the official [`kubernetes-sigs/windows-gmsa`](https://github.com/kubernetes-sigs/windows-gmsa) webhook and a Windows host (not managed by CNDS).

:::note[RSAT cmdlets do not validate against Samba]
`Install-ADServiceAccount` / `Test-ADServiceAccount` (the *ActiveDirectory* PowerShell module) rely on **ADWS** (Active Directory Web Services), which Samba does **not** implement — they fail with "no ADWS server". This is not a gMSA defect: the account is still consumable by a service via the Linux keytab or the webhook above. To verify, retrieve the password over LDAP (below), not via those cmdlets.
:::

## Fields

| Field | Description |
| --- | --- |
| `domainRef` | Target Managed domain. |
| `dnsHostName` | DNS/SPN name of the service (defaults to `<name>.<zone>`). |
| `allowedViewers[]` | Principals (sAMAccountName or DN) authorized to retrieve the password (`msDS-GroupMSAMembership`). |
| `passwordIntervalDays` | Rotation interval (defaults to 30). |
| `deletionPolicy` | `Delete` (default) removes the account; `Orphan` leaves it. |

## Status

`samAccountName` (`<name>$`), `dn`, `viewers`, `conditions` (`Ready`).

## Retrieve and use (authorized Linux client)

```
# as an authorized principal, retrieve the current password:
samba-tool user getpassword 'websvc$' --attributes=virtualClearTextUTF16
# or export a keytab and authenticate as the account:
kinit -k -t websvc.keytab 'websvc$@CORP.EXAMPLE.ORG'
```

## Automatic keytab delivery (`spec.keytab`)

So that Linux pods can consume the gMSA without wiring anything themselves, fill in `spec.keytab`: the operator deploys a dedicated **provider** that joins the domain (its machine account automatically becomes an authorized viewer), retrieves the rotating password over LDAP/GSSAPI, derives the Kerberos keys, and writes the **keytab into a Secret**. Your pods mount this Secret (`krb5.keytab`) and run `kinit -k`.

```yaml
spec:
  domainRef:
    name: corp
  keytab:
    joinSecretRef:  # one-shot join credentials (e.g. Administrator)
      name: gmsa-join
    joinUsernameKey: username          # optional (defaults to Administrator)
    joinPasswordKey: password          # optional (defaults to password)
    secretName: websvc-keytab          # optional (defaults to <name>-keytab)
    refreshInterval: 1h                # optional (defaults to 1h)
    # scheduling: {nodeSelector, affinity, tolerations, priorityClassName, runtimeClassName}  # provider placement
```

The provider exposes no operator credential: the operator only creates the Secret (empty) and a Role limited to that single Secret for the provider; it never reads the Secrets. A consumer:

```yaml
volumes:
  - name: gmsa
    secret:
      secretName: websvc-keytab
# then inside the container:  kinit -k -t /mnt/gmsa/krb5.keytab 'websvc$@CORP.EXAMPLE.ORG'
```

A gMSA's keytab is by nature a shared credential (one identity for N pods): it lives in a Secret, mounted by the consumer pods.

### Manual sidecar

The underlying binary is `agent gmsa-keytab`, usable by hand as a sidecar with an existing viewer identity. Configuration through `CNDS_GMSA_{DN,REALM,DNSHOST,DC,ACCOUNT,KEYTAB|SECRET,REFRESH}` variables, viewer identity through `CNDS_GMSA_VIEWER_KT`/`CNDS_GMSA_VIEWER` (machine keytab) or an existing `KRB5CCNAME` ticket.

The agent creates the account (`samba-tool service-account create`, local, without credentials), enables it (it is created disabled), and authorizes the viewers. The KDS root key is created at domain provisioning and is usable immediately. The password → keytab derivation (parsing the `msDS-ManagedPassword` blob, AES `utf-16-le→utf-8` encoding, computer-form salt, RFC 3962 string2key) produces a keytab usable directly (`kinit -k` → TGT).
