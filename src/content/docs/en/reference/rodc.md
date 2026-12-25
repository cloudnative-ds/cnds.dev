---
title: "Read-only domain controller (`SambaDomainRO`, RODC)"
---

`SambaDomainRO` deploys a **RODC** (Read-Only Domain Controller): a **read-only** replica of a **remote** writable domain — typically on an **edge / branch-office / DMZ cluster**, against a central domain (a CNDS `SambaDomain` in another cluster, **or a Windows AD**).

A RODC holds a **filtered, read-only** copy of the directory: it carries **no FSMO role**, **refuses writes** (clients are redirected to a writable DC), and **caches no account secret by default**.

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaDomainRO
metadata:
  name: edge-lyon
spec:
  source:                          # the remote writable domain to replicate
    realm: CORP.EXAMPLE.ORG
    netbiosName: CORP
    dcAddresses: [10.0.0.10]       # writable DCs reachable from this cluster
    joinSecretRef:  # required for an EXTERNAL source; omitted for a co-located Managed source (see below)
      name: rodc-join
  functionalLevel: "2016"          # source FL; required when an external source is above 2008_R2 (see below)
  count: 1                         # 1..7 RODCs on this site
  image: icr.example/samba-dc:mssntp-rodc   # MUST carry the RODC join.py patch
  tls:  # cert-manager issuer for the LDAPS certificate
    issuerRef:
      name: edge-issuer
  addressing: LoadBalancer         # LoadBalancer (default) | ClusterIP
```

There is no local `domainRef`: the writable domain lives elsewhere and is reached over the network. The source therefore describes itself as a foreign domain (realm, NetBIOS, DC addresses, join Secret), in the same form as [`SambaFileServer.externalDomain`](/en/reference/fileserver/), whether the source is CNDS or Windows.

## Join credentials

Joining a RODC requires an account with near-Domain Admins rights **at join time**. CNDS supplies this account differently depending on the source, so that no domain secret stays at rest:

- **Co-located Managed CNDS source** (a `SambaDomain` in the **same namespace** serves the `source.realm`): omit `joinSecretRef`. The operator materializes the source domain's `Administrator` credential into a `<name>-rodc-join` Secret **for the duration of the join only**, then deletes it once the RODC is joined (it is recreated automatically if the PVC is lost). The source PDC's agent writes this Secret; the operator only deletes it.
- **External source** (Windows AD, or CNDS in another cluster): `joinSecretRef` is **required** and carries an account authorized to add a RODC (`username`/`password` keys). Delete the Secret after the join.

## `spec` fields

| Field | Default | Description |
| --- | --- | --- |
| `source` | required | The remote writable domain: `realm`, `netbiosName`, `dcAddresses[]` (≥1), and `joinSecretRef` (`username`/`password` keys, right to **add a RODC**) — **required for an external source, optional for a co-located Managed source** (see *Join credentials*). |
| `functionalLevel` | — | AD functional level of the **source** domain (`2008_R2`, `2012`, `2012_R2`, `2016`). Samba refuses to start a DC whose `ad dc functional level` is **below** the domain's (otherwise `failed to prime database`). For a **co-located Managed** source the operator inherits it from the live `SambaDomain` and this field is ignored. For an **external** source (the remote domain is opaque), **declare it** when it is above `2008_R2`. |
| `count` | `1` | Number of RODCs on this site (1–7). Pods named `<name>-<n>`. |
| `image` | operator image | DC container image. **MUST** carry the **RODC `join.py` Kerberos patch** (`samba-dc:mssntp-rodc` or newer): filtered replication binds over Kerberos while `ntlm auth = disabled`. |
| `tls.issuerRef` | required | cert-manager issuer for the **LDAPS** certificate served to edge clients. |
| `addressing` | `LoadBalancer` | How each RODC is exposed (and the address it registers for itself in the AD zone): `LoadBalancer` (reachable by edge clients) or `ClusterIP`. |
| `storage` | — | RODC base volume (block, RWO). |
| `placement` / `scheduling` / `resources` | — | Placement (soft anti-affinity if `count > 1`), affinity/tolerations, compute resources. |
| `hibernation` | `false` | **All-or-nothing** for the site: `true` deletes the RODC pods while keeping their PVCs, Services and certificates (and drops the materialized join credential); the site goes `Ready=False`/`Hibernated`. Dropping the field wakes the RODCs from their volumes, with no rejoin. See [Hibernation](../lifecycle/#hibernation). |

## Secret caching (Password Replication Policy)

By default, the RODC **caches no account secret**: Samba's default **denies everything** until an account is added to the **Allowed RODC Password Replication Group**. Add to it the accounts whose **local authentication** you want to allow on the edge site (offline or without a round trip to the central site); the others are still authenticated by referring back to the writable DC.

## Status

| Field | Description |
| --- | --- |
| `sourceRealm` | The replicated realm (display). |
| `rodcs[]` | Per replica: `name`, `netbiosName` (`UPPER(name)-<n>`), `address` (LB IP or ClusterIP registered in the AD zone). |
| `conditions` | `Ready` when the RODCs replicate and serve. |

See also: to take over an existing forest by promoting writable DCs, [Migration](/en/migration/); for a file server that is a member of an external AD, [`SambaFileServer`](/en/reference/fileserver/).
