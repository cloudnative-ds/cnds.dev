---
title: "SambaOrganizationalUnit"
---

Une **unité d'organisation** (OU) range les objets du domaine en arborescence. Un utilisateur ou un groupe se **place dans une OU** via son champ `ouRef` ; sans OU, ils tombent sous l'OU racine (`spec.directory.rootOU`, `cnds` par défaut). Mode `Managed`.

## Exemple

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaOrganizationalUnit
metadata:
  name: services
  namespace: ad
spec:
  domainRef:
    name: corp
  name: services
  parentRef:            # facultatif : OU parente
    name: infra
  description: Comptes de service
  deletionPolicy: Delete
```

DN obtenu : `OU=services,OU=infra,OU=cnds,DC=corp,DC=example,DC=org`.

## Champs de `spec`

| Champ | Défaut | Description |
| --- | --- | --- |
| `domainRef.name` | — | Le `SambaDomain` servi (même namespace). |
| `name` | — | Nom de l'OU (`ou`). **Immuable.** |
| `parentRef.name` | OU racine | `SambaOrganizationalUnit` parente. Absent = directement sous l'OU racine. **Immuable.** |
| `description` | — | Description de l'OU (rétablie si déclarée). |
| `deletionPolicy` | `Delete` | `Delete` supprime l'OU ; `Orphan` la laisse. |

## Comportement

Une OU **non vide** n'est **jamais supprimée** : la ressource passe `Ready=False`, raison `DeletionBlocked`, jusqu'à ce qu'elle soit vide (supprimez d'abord les objets qu'elle contient). Voir les [règles communes](/fr/reference/directory/#règles-communes).

## `status`

| Champ | Description |
| --- | --- |
| `objectGUID` | GUID AD de l'OU — c'est par lui que la ressource retrouve son objet, jamais par le nom. |
| `dn` | DN complet de l'OU. |
| `conditions[]` | `Ready` et sa raison (`DeletionBlocked`, `DomainDetached`…). |
