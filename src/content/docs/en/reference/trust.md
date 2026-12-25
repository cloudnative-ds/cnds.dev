---
title: "Domain trust (`SambaTrust`)"
---
:::note[Microsoft-equivalent component]
Active Directory trusts build on Samba and the public `MS-ADTS` specification. `Active Directory` and `Windows` are trademarks of Microsoft. See the [IP & licenses](/en/legal/).
:::


`SambaTrust` creates an **Active Directory trust** between a local CNDS domain and a **foreign** domain — another CNDS forest, or a Windows AD. The foreign domain is described as for an external file server or a RODC: realm, NetBIOS, reachable DCs, and a Secret with an account allowed to create the trust.

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaTrust
metadata:
  name: corp-to-partners
  namespace: samba-corp
spec:
  domainRef:
    name: corp                      # local SambaDomain (same namespace)
  remote:
    realm: PARTNERS.EXAMPLE.ORG
    netbiosName: PARTNERS
    dcAddresses: [10.1.0.10]         # writable DCs of the remote domain
    joinSecretRef:                   # Domain Admin of the remote domain, keys username/password
      name: partners-trust-admin
  type: external                     # external | forest
  direction: both                   # incoming | outgoing | both
  deletionPolicy: Delete             # Delete | Orphan
```

## DNS prerequisite: conditional forwarding

Creating a trust — and the authentication that later crosses it — requires each forest to **resolve the other's AD records**, including the `_msdcs` locator zone, **without a forwarding loop**. Samba's **internal** DNS has only a global forwarder, which loops when two domains forward to each other. The local domain must therefore use the **BIND9** backend and declare a conditional forwarder to the remote realm:

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaDomain
metadata:
  name: corp
  namespace: samba-corp
spec:
  # ...
  dns:
    backend: bind9
    conditionalForwarders:
      - zone: partners.example.org
        servers: [10.1.0.10]
```

This is what a Windows DC does (conditional forwarders **on the DC**). See [`SambaDomain.spec.dns`](/en/reference/sambadomain/). The remote domain needs the symmetric conditional forwarder to the local realm for a `both` trust (or for inbound authentication).

## Credentials

`spec.remote.joinSecretRef` carries an account of the **remote** domain allowed to create a trust (a Domain Admin of the remote forest root), keys `username`/`password`. It is passed to `samba-tool` over stdin (never on argv nor in the environment), on the DC that holds the local privileged context (the PDC emulator). Delete the Secret once the trust is established.

## `spec` fields

| Field | Default | Description |
| --- | --- | --- |
| `domainRef` | required | Local `SambaDomain` (same namespace) the trust is created on. |
| `remote` | required | Trusted foreign domain: `realm`, `netbiosName`, `dcAddresses[]`, `joinSecretRef`. |
| `type` | `external` | `external` (a single domain, SID-filtered by default) or `forest` (a transitive forest-to-forest trust between forest roots). |
| `direction` | `both` | Direction from the local domain's point of view: `incoming` (the remote trusts us), `outgoing` (we trust the remote), `both`. |
| `deletionPolicy` | `Delete` | On resource deletion: `Delete` (`samba-tool domain trust delete`) or `Orphan` (leave the trust in the directory). |

## Status

| Field | Description |
| --- | --- |
| `trustedRealm` | The trusted remote realm (display). |
| `conditions` | `Ready` when the trust is established. |

## Verify

On a DC of the local domain:

```console
$ samba-tool domain trust list
Type[External] Transitive[No]  Direction[BOTH]     Name[partners.example.org]
```

And, for an inter-realm `kinit` (the local domain gets a TGT from the remote realm), that the conditional forwarder resolves the remote DC:

```console
$ kinit administrator@PARTNERS.EXAMPLE.ORG
$ klist | grep krbtgt/PARTNERS
```
