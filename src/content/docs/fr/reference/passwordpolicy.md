---
title: "SambaPasswordPolicy"
---

`SambaPasswordPolicy` crée un **Password Settings Object (PSO)** : une politique de mot de passe et de verrouillage **par utilisateur ou groupe** qui **surcharge** la politique par défaut du domaine ([`SambaDomain.spec.passwordPolicy`](/fr/reference/sambadomain/#politique-de-mot-de-passe)). Mode `Managed`.

## Exemple

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaPasswordPolicy
metadata:
  name: admins-stricte
  namespace: ad
spec:
  domainRef:
    name: corp
  precedence: 10
  policy:
    minLength: 20
    complexity: true
    maxAgeDays: 30
    lockoutThreshold: 3
  appliesTo:
    - kind: SambaGroup
      name: admins
    - kind: SambaUser
      name: alice
  deletionPolicy: Delete
```

## Champs de `spec`

| Champ | Défaut | Description |
| --- | --- | --- |
| `domainRef.name` | — | Le `SambaDomain` servi (même namespace). |
| `precedence` | — | Priorité : quand plusieurs PSO (ou un PSO et le défaut du domaine) s'appliquent au même compte, celui de **précédence la plus basse** l'emporte. |
| `policy` | — | Les mêmes champs que [`SambaDomain.spec.passwordPolicy`](/fr/reference/sambadomain/#politique-de-mot-de-passe) (`minLength`, `complexity`, `maxAgeDays`, `minAgeDays`, `historyLength`, `lockoutThreshold`, `lockoutDurationMinutes`, `lockoutResetMinutes`). Un champ non posé prend la valeur **courante du domaine** à la création (un PSO porte toujours des valeurs concrètes, pas d'héritage dynamique). |
| `appliesTo[]` | — | Réfs `{kind, name}` (`SambaUser`/`SambaGroup`, même namespace/domaine) gouvernées. **Au moins une.** L'ensemble est **imposé** : une cible liée hors-bande est déliée. Le PSO attend qu'une réf soit `Ready`. |
| `deletionPolicy` | `Delete` | `Delete` supprime le PSO ; `Orphan` le laisse. |

## Comportement

L'agent (**PDC** uniquement) applique via `samba-tool domain passwordsettings pso` : il lit l'existant et n'écrit que les différences (pas d'écriture inutile à chaque boucle). En mode `Detached`, la ressource reste `Ready=False` (raison `DomainDetached`). Voir les [règles communes](/fr/reference/directory/#règles-communes).

## `status`

| Champ | Description |
| --- | --- |
| `appliedTo[]` | Les comptes effectivement liés au PSO. |
| `conditions[]` | `Ready` et sa raison (`ReferenceNotReady`, `DomainDetached`…). |
