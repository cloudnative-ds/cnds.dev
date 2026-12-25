---
title: "SambaDNSRecord"
---

`SambaDNSRecord` manages the **DNS records** of one name and type (`A`, `AAAA`, `CNAME`, `SRV`, `TXT`, `PTR`) in a zone of the domain's **AD DNS** — the **forward** zone by default, or a zone managed by [`SambaDNSZone`](/en/reference/dnszone/) (e.g. a **reverse** zone for `PTR`). `Managed` mode.

## Example

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaDNSRecord
metadata:
  name: app
  namespace: ad
spec:
  domainRef:
    name: corp
  name: app
  type: A
  data: ["192.0.2.50"]
  deletionPolicy: Delete
```

Reverse (`PTR`) record in a reverse zone created by [`SambaDNSZone`](/en/reference/dnszone/):

```yaml
spec:
  domainRef: { name: corp }
  zone: "2.0.192.in-addr.arpa"
  name: "50"                       # last octet of 192.0.2.50
  type: PTR
  data: ["app.corp.example.org"]
```

## `spec` fields

| Field | Default | Description |
| --- | --- | --- |
| `domainRef.name` | — | The served `SambaDomain` (same namespace). |
| `name` | — | Name **relative to the zone** (`app` → `app.<zone>`). For a `PTR`, the last octet(s) of the address. **Immutable.** |
| `type` | — | `A`, `AAAA`, `CNAME`, `SRV`, `TXT` or `PTR`. **Immutable.** |
| `zone` | forward zone | The record's zone. Absent = the domain's **forward** AD zone; otherwise a zone managed by [`SambaDNSZone`](/en/reference/dnszone/) (e.g. reverse for `PTR`). The zone must exist. **Immutable.** |
| `data[]` | — | Each record's data, in `samba-tool` syntax: an address (`A`/`AAAA`), a host name (`CNAME`), `"target port priority weight"` (`SRV`), a text (`TXT`), an FQDN (`PTR`). 1 to 16 entries. |
| `deletionPolicy` | `Delete` | `Delete` removes the records the resource created; `Orphan` leaves them. |

## Behavior

The resource adds the missing records and removes **only those it created** (`status.applied`): records added by hand, or by the domain's machines, are never removed. In `Detached` mode it stays `Ready=False` (reason `DomainDetached`) and writes nothing. See the [common rules](/en/reference/directory/#common-rules).

## `status`

| Field | Description |
| --- | --- |
| `applied[]` | The record data created by this resource — the only ones ever removed. |
| `conditions[]` | `Ready` and its reason (`DomainDetached`, DNS error…). |
