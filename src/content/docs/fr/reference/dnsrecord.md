---
title: "SambaDNSRecord"
---

`SambaDNSRecord` gère les **enregistrements DNS** d'un même nom et type (`A`, `AAAA`, `CNAME`, `SRV`, `TXT`, `PTR`) dans une zone du **DNS AD** du domaine — la zone **directe** par défaut, ou une zone gérée par [`SambaDNSZone`](/fr/reference/dnszone/) (p. ex. une zone **inverse** pour les `PTR`). Mode `Managed`.

## Exemple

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

Enregistrement inverse (`PTR`) dans une zone inverse créée par [`SambaDNSZone`](/fr/reference/dnszone/) :

```yaml
spec:
  domainRef: { name: corp }
  zone: "2.0.192.in-addr.arpa"
  name: "50"                       # dernier octet de 192.0.2.50
  type: PTR
  data: ["app.corp.example.org"]
```

## Champs de `spec`

| Champ | Défaut | Description |
| --- | --- | --- |
| `domainRef.name` | — | Le `SambaDomain` servi (même namespace). |
| `name` | — | Nom **relatif à la zone** (`app` → `app.<zone>`). Pour un `PTR`, le ou les derniers octets de l'adresse. **Immuable.** |
| `type` | — | `A`, `AAAA`, `CNAME`, `SRV`, `TXT` ou `PTR`. **Immuable.** |
| `zone` | zone directe | Zone de l'enregistrement. Absent = zone AD **directe** du domaine ; sinon une zone gérée par [`SambaDNSZone`](/fr/reference/dnszone/) (p. ex. inverse pour les `PTR`). La zone doit exister. **Immuable.** |
| `data[]` | — | Données de chaque enregistrement, en syntaxe `samba-tool` : une adresse (`A`/`AAAA`), un nom d'hôte (`CNAME`), `"cible port priorité poids"` (`SRV`), un texte (`TXT`), un FQDN (`PTR`). 1 à 16 entrées. |
| `deletionPolicy` | `Delete` | `Delete` retire les enregistrements créés par la ressource ; `Orphan` les laisse. |

## Comportement

La ressource ajoute les enregistrements manquants et ne supprime **que ceux qu'elle a créés** (`status.applied`) : les enregistrements ajoutés à la main, ou par les machines du domaine, ne sont jamais retirés. En mode `Detached`, elle reste `Ready=False` (raison `DomainDetached`) et n'écrit rien. Voir les [règles communes](/fr/reference/directory/#règles-communes).

## `status`

| Champ | Description |
| --- | --- |
| `applied[]` | Les données d'enregistrement créées par cette ressource — les seules jamais retirées. |
| `conditions[]` | `Ready` et sa raison (`DomainDetached`, erreur DNS…). |
