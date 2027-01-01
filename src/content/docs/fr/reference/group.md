---
title: "SambaGroup"
---

`SambaGroup` crée un **groupe** du domaine (groupe de sécurité, portée `Global`, `DomainLocal` ou `Universal`), gère sa **liste de membres** (utilisateurs et groupes gérés), et peut rendre ce groupe **membre de groupes builtin** (délégation d'administration) via `memberOf`. Mode `Managed`.

## Exemple

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaGroup
metadata:
  name: ingenieurs
  namespace: ad
spec:
  domainRef:
    name: corp
  name: ingenieurs
  scope: Global
  ouRef:                 # facultatif
    name: services
  description: Équipe ingénierie
  members:
    - kind: SambaUser
      name: alice
    - kind: SambaGroup
      name: stagiaires
  deletionPolicy: Delete
```

## Champs de `spec`

| Champ | Défaut | Description |
| --- | --- | --- |
| `domainRef.name` | — | Le `SambaDomain` servi (même namespace). |
| `name` | — | `sAMAccountName` du groupe. **Immuable.** |
| `scope` | `Global` | Portée AD : `Global`, `DomainLocal` ou `Universal`. **Immuable.** |
| `ouRef.name` | OU racine | `SambaOrganizationalUnit` où placer le groupe. Changer déplace le groupe. |
| `description` | — | Description (rétablie si déclarée). |
| `members[]` | — | Membres `{kind, name}` (`SambaUser` ou `SambaGroup`), même namespace/domaine. La liste est **imposée** : un membre ajouté à la main est retiré. Un membre non `Ready` garde le groupe `Ready=False` (raison `ReferenceNotReady`). |
| `memberOf[]` | — | Groupes **builtin** que ce groupe rejoint (délégation d'admin). Voir ci-dessous. |
| `deletionPolicy` | `Delete` | `Delete` supprime le groupe ; `Orphan` le laisse. |

## Délégation vers les groupes builtin (`memberOf`)

`memberOf` rend ce groupe **membre de groupes builtin** (p. ex. `Domain Admins`, `Backup Operators`). Chaque builtin visé doit figurer dans l'allowlist du domaine [`spec.directory.allowedBuiltinGroups`](/fr/reference/sambadomain/#délégation-vers-les-groupes-builtin) ; sinon le groupe reste `Ready=False`. L'opérateur ne gère **que** l'appartenance de **ce** groupe dans le builtin (il ajoute ou retire son DN), jamais les autres membres ni les ACL du builtin. Pour déléguer de l'admin, mettez les utilisateurs dans ce groupe (`members`) et le groupe dans `Domain Admins`.

:::caution[Délégation d'administration]
Rendre un groupe membre de `Domain Admins` (ou d'un autre groupe protégé) est une délégation Tier-0. Les ajouts et retraits sont tracés par les Events `BuiltinMembershipGranted` et `BuiltinMembershipRevoked`. L'objet membre hérite d'`adminCount=1` (SDProp) : comportement AD normal.
:::

## `status`

| Champ | Description |
| --- | --- |
| `objectGUID` | GUID AD du groupe — identité stable, jamais le nom. |
| `dn` | DN complet du groupe. |
| `conditions[]` | `Ready` et sa raison (`ReferenceNotReady`, `BuiltinGroupNotAllowed`, `DomainDetached`…). |

Voir aussi les [règles communes](/fr/reference/directory/#règles-communes).
