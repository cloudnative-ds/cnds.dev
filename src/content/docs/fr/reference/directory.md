---
title: "Objets d'annuaire"
---

En mode `management: Managed`, les objets d'annuaire — OU, utilisateurs, groupes, enregistrements DNS, politiques de mot de passe — se déclarent en ressources Kubernetes, dans le namespace de leur `SambaDomain`. L'agent du pod DC les applique dans l'annuaire ; voir [Modèle de sécurité](/fr/security/).

Pour un domaine `Detached`, ces ressources ne sont pas appliquées : elles restent `Ready=False`, raison `DomainDetached`. Elles peuvent être supprimées à tout moment sans modifier l'annuaire.

## Règles communes

| Règle | Comportement |
| --- | --- |
| Périmètre | Tout objet géré vit sous l'OU racine `OU=<spec.directory.rootOU>` (défaut `cnds`), créée au besoin. Rien en dehors n'est jamais modifié. |
| Propriété | Un objet est retrouvé par son `objectGUID` (`status.objectGUID`), jamais par son nom. |
| Objet existant | Si un objet du même nom existe déjà, la ressource passe `Ready=False`, raison `AlreadyExists`, et l'objet n'est pas touché. L'annotation `cnds.dev/adopt: "true"` permet de le reprendre. |
| Dérive | Seuls les attributs **déclarés** dans la ressource sont rétablis, toutes les `CNDS_DIRECTORY_RESYNC` (60 s par défaut). Les autres attributs, modifiés à la main, ne sont pas touchés. |
| Objet supprimé à la main | Il est recréé à la boucle suivante, avec un nouvel `objectGUID`. |
| Suppression | `deletionPolicy: Delete` (défaut) supprime l'objet AD ; `Orphan` le laisse en place. |
| Domaine supprimé | Les ressources restent supprimables : leur finalizer est libéré sans toucher l'annuaire. |

## SambaDomain : politique d'annuaire

| Champ | Défaut | Description |
| --- | --- | --- |
| `spec.directory.rootOU` | `cnds` | OU, sous la racine du domaine, où vivent tous les objets gérés. |
| `spec.directory.machineAccountQuota` | *(domaine : 0 à la création)* | Valeur de `ms-DS-MachineAccountQuota` : combien de comptes machine un utilisateur ordinaire peut créer. Appliqué seulement à la création d'un nouveau domaine. |
| `spec.directory.defaultComputerOURef` | *(non posé)* | Redirige les comptes machine joints **sans OU explicite** (jointure Windows, `net ads join` sans `createcomputer=`) vers la `SambaOrganizationalUnit` référencée, au lieu de `CN=Computers`. |

### Placement des comptes machine (`defaultComputerOURef`)

Une `SambaGroupPolicy` ne peut être liée qu'à une **OU** (ou à la racine), jamais au conteneur
intégré `CN=Computers`. Or une machine jointe au domaine sans OU cible y atterrit par défaut : les
GPO liées à une OU ne l'atteignent alors jamais.

`defaultComputerOURef` règle cela en repointant l'objet bien connu « Computers » du domaine (la cible
du `redircmp` d'Active Directory) vers l'OU choisie. Dès lors, toute machine jointe sans OU explicite
est créée dans cette OU et reçoit les GPO qui y sont liées.

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaOrganizationalUnit
metadata:
  name: workstations
spec:
  domainRef:
    name: corp
  name: Workstations
---
apiVersion: cnds.dev/v1alpha1
kind: SambaDomain
metadata:
  name: corp
spec:
  directory:
    defaultComputerOURef:  # les nouvelles machines y atterrissent
      name: workstations
```

- L'OU doit être **Ready**. Appliqué par le détenteur PDC, domaines **Managed** uniquement.
- Les membres joints par CNDS (SambaFileServer, RADIUS) gardent leur propre OU (`OU=machines`),
  car ils précisent `createcomputer=` à la jointure — ils ne sont pas affectés.
- **Agit seulement si le champ est posé** : retirer le champ **ne restaure pas** `CN=Computers`
  (même prudence que `machineAccountQuota` : un domaine existant n'est jamais modifié en silence) ;
  les machines déjà présentes dans `CN=Computers` ne sont pas déplacées — seules les **nouvelles**
  jointures sont redirigées.
