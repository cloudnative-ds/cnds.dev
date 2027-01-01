---
title: "UpdateApproval"
---

> Vue d'ensemble du sous-système : [Mises à jour Windows (remplacement WSUS)](/fr/windows-updates/).

`UpdateApproval` (`updappr`) choisit quelles mises à jour (par KB ou GUID) le serveur offre, et à quels groupes de clients. Rien ne se déploie tant que ce n'est pas approuvé : `update-server` n'offre à un poste que les mises à jour approuvées pour son groupe de cibles (*client-side targeting* : une GPO pose `TargetGroup` sur le poste, qui l'annonce dans `SyncUpdates`). D'où le déploiement par anneaux : `Test` → `Pilote` → `Production`.

```yaml
apiVersion: cnds.dev/v1alpha1
kind: UpdateApproval
metadata:
  name: dec-2022-pilote
  namespace: ad
spec:
  serverRef:
    name: corp
  updates:
    - kb: "5021249"            # par KB (résolu côté serveur, étendu à son bundle)
    # - guid: 6ab34e3a-…       # …ou par GUID
  autoApprove:
    classifications: ["Security Updates", "Critical Updates"]  # …ou par règle (voir ci-dessous)
  targets:
    - targetGroup: "Pilote"    # offert au groupe "Pilote"
    # - allClients: true       # …ou à TOUS les groupes (groupe "*")
```

L'opérateur agrège toutes les `UpdateApproval` d'un serveur en une politique `approvals.json` par groupe, montée en ConfigMap dans `update-server`. Un KB absent du miroir est signalé dans le `status` (condition `Approved=False`).

L'assignation du groupe de cibles côté poste (client-side targeting) se fait par GPO — voir [Diriger les postes vers le serveur](/fr/reference/updateserver/#diriger-les-postes-vers-le-serveur).

## Approbation par règle (`autoApprove.classifications`)

En plus de la liste explicite `updates`, `autoApprove.classifications` approuve **toute mise à jour logicielle** d'une classification Windows (`Security Updates`, `Critical Updates`, `Update Rollups`…). Le serveur étend la règle contre son catalogue (une mise à jour appartient à une classification quand son graphe de prérequis contient le GUID de catégorie correspondant) : les nouvelles mises à jour de la classification sont approuvées **à mesure qu'elles arrivent**, sans tenir de liste de KB. Les noms sont insensibles à la casse. La règle s'applique au(x) même(s) `targets` que l'approbation ; combinez-la avec le déploiement par anneaux (approuver une classification d'abord sur `Pilote`, puis `Production`).
