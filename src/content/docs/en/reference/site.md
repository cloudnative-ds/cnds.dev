---
title: "SambaSite"
---

`SambaSite` declares an **Active Directory site** and the **subnets** (CIDR) mapped to it. AD matches a client's IP to a subnet, and so to a site, so domain members (and the DC-Locator) prefer a domain controller in **their own site**. A domain starts with a single `Default-First-Site-Name`; create sites to make a **multi-subnet** (or **multi-cluster**) domain site-aware. `Managed` mode.

![Site-aware DC-Locator: the client 10.0.2.42 is matched to subnet 10.0.2.0/24, so to the Lyon site, and directed to the local DC dc-lyon rather than dc-paris. SambaSite declares the sites and subnets; dcs[].site places each DC in its site.](/assets/sites-flow-en.svg)

## Example

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaSite
metadata:
  name: paris
  namespace: ad
spec:
  domainRef:
    name: corp
  name: Paris
  subnets:
    - 10.0.1.0/24
    - 2001:db8:1::/64
  deletionPolicy: Delete
```

## `spec` fields

| Field | Default | Description |
| --- | --- | --- |
| `domainRef.name` | — | The served `SambaDomain` (same namespace). |
| `name` | — | Site name (the CN under `CN=Sites,CN=Configuration`), e.g. `Paris`. **Immutable.** |
| `subnets[]` | — | Subnets (CIDR, IPv4 or IPv6) mapped to the site. The set is **enforced**: a subnet dropped from the list is unbound. A subnet belongs to **one** site. |
| `deletionPolicy` | `Delete` | `Delete` removes the site and its subnets; `Orphan` leaves them. `Default-First-Site-Name` is **never** removed. |

## Behavior

The site and its subnets are reconciled by the agent (**PDC** only) via `samba-tool sites`, idempotently (state is read from the directory, only differences are written). A subnet bound out-of-band to this site but absent from the list is unbound.

On deletion the agent removes the subnets, then the site. A site that **still holds a DC** cannot be removed (`samba-tool` refuses): the resource stays `Ready=False` until the DC is moved out.

To **place a DC** in a site, set [`SambaDomain.spec.dcs[].site`](/en/reference/sambadomain/#multiple-dcs-multi-dc) on the DC set: the DC joins straight into the site (the first provisioned DC stays in `Default-First-Site-Name`).

:::note[Per-site SRV records]
Once DCs are present in a site, Samba publishes the `_ldap._tcp.<site>._sites.<domain>` records that make the DC-Locator site-aware: a client whose IP falls in a subnet of the site is directed to a DC in that site.
:::

## `status`

| Field | Description |
| --- | --- |
| `appliedSubnets[]` | The subnets actually bound to the site. |
| `conditions[]` | `Ready` and its reason (`DomainDetached`, non-empty site on deletion…). |
