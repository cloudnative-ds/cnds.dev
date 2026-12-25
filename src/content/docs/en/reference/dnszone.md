---
title: "SambaDNSZone"
---

`SambaDNSZone` creates and manages a **DNS zone** served by the domain's AD DNS: a **forward** zone, or a **reverse** zone (`<octets>.in-addr.arpa` for IPv4, `<nibbles>.ip6.arpa` for IPv6). A reverse zone is what makes `PTR` records — and so **reverse resolution** (IP → name) — possible. `Managed` mode.

## Example

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaDNSZone
metadata:
  name: rev-192-0-2
  namespace: ad
spec:
  domainRef:
    name: corp
  zone: "2.0.192.in-addr.arpa"
  deletionPolicy: Orphan
```

Records are then added with [`SambaDNSRecord`](/en/reference/dnsrecord/) targeting this `zone`:

```yaml
spec:
  domainRef: { name: corp }
  zone: "2.0.192.in-addr.arpa"
  name: "50"
  type: PTR
  data: ["app.corp.example.org"]
```

## `spec` fields

| Field | Default | Description |
| --- | --- | --- |
| `domainRef.name` | — | The served `SambaDomain` (same namespace). |
| `zone` | — | The zone FQDN: forward (`lab.example.org`) or reverse (`<octets>.in-addr.arpa`, `<nibbles>.ip6.arpa`). **Immutable.** |
| `deletionPolicy` | `Orphan` | `Orphan` leaves the zone (and its records) in place when the resource is deleted; `Delete` removes the zone **with all its records**. |

## Behavior

The DC agent creates the zone if it does not exist (`samba-tool dns zonecreate`), idempotently. Deletion follows `deletionPolicy`. In `Detached` mode the resource stays `Ready=False` (reason `DomainDetached`).

:::note[Reverse zone: name format]
For a `192.0.2.0/24` network, the reverse zone is `2.0.192.in-addr.arpa` (network octets in reverse order). A `PTR` record in that zone has the host's last octet as its `name` (`50` for `192.0.2.50`).
:::

## `status`

| Field | Description |
| --- | --- |
| `conditions[]` | `Ready` and its reason (`DomainDetached`, `samba-tool dns` error…). |
