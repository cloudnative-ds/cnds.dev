---
title: "SambaDNSZone"
---

`SambaDNSZone` crée et gère une **zone DNS** servie par le DNS AD du domaine : une zone **directe**, ou une zone **inverse** (`<octets>.in-addr.arpa` en IPv4, `<nibbles>.ip6.arpa` en IPv6). Une zone inverse est ce qui rend possibles les enregistrements `PTR`, donc la **résolution inverse** (IP → nom). Mode `Managed`.

## Exemple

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

Les enregistrements se posent ensuite avec [`SambaDNSRecord`](/fr/reference/dnsrecord/) en ciblant cette `zone` :

```yaml
spec:
  domainRef: { name: corp }
  zone: "2.0.192.in-addr.arpa"
  name: "50"
  type: PTR
  data: ["app.corp.example.org"]
```

## Champs de `spec`

| Champ | Défaut | Description |
| --- | --- | --- |
| `domainRef.name` | — | Le `SambaDomain` servi (même namespace). |
| `zone` | — | FQDN de la zone : directe (`lab.example.org`) ou inverse (`<octets>.in-addr.arpa`, `<nibbles>.ip6.arpa`). **Immuable.** |
| `deletionPolicy` | `Orphan` | `Orphan` laisse la zone (et ses enregistrements) en place à la suppression de la ressource ; `Delete` retire la zone **avec tous ses enregistrements**. |

## Comportement

L'agent du DC crée la zone si elle n'existe pas (`samba-tool dns zonecreate`), de façon idempotente. La suppression suit `deletionPolicy`. En mode `Detached`, la ressource reste `Ready=False` (raison `DomainDetached`).

:::note[Zone inverse : format du nom]
Pour un réseau `192.0.2.0/24`, la zone inverse est `2.0.192.in-addr.arpa` (octets du réseau en ordre inverse). Un enregistrement `PTR` dans cette zone a pour `name` le dernier octet de l'hôte (`50` pour `192.0.2.50`).
:::

## `status`

| Champ | Description |
| --- | --- |
| `conditions[]` | `Ready` et sa raison (`DomainDetached`, erreur `samba-tool dns`…). |
