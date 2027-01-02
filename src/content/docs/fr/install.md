---
title: "Installation (chart Helm)"
---

L'opérateur est distribué comme un chart Helm signé sur GitHub Container Registry. La seule valeur
que vous **devez** renseigner est `watchNamespaces` — l'opérateur n'a aucun droit à l'échelle du
cluster et refuse de démarrer sans au moins un namespace à gérer.

```bash
helm install cnds oci://ghcr.io/cloudnative-ds/cnds/cnds --version 0.1.0 \
  -n cnds-system --create-namespace \
  --set watchNamespaces='{ad}' --set createNamespaces='{ad}'
```

Cela tire chaque image de composant au tag de release correspondant (`:v0.1.0`) depuis
`ghcr.io/cloudnative-ds/cnds/*` — toutes publiques. Pour un cluster air-gap ou régulé, épinglez
chaque image par digest avec `--set image.operator=…@sha256:…` (voir les valeurs ci-dessous) ;
les images opérateur et DC sont les seules qu'une install minimale mono-contrôleur tire.

Le chart est signé avec cosign keyless ; vérifiez-le avant l'install si votre politique l'exige :

```bash
cosign verify ghcr.io/cloudnative-ds/cnds/cnds:0.1.0 \
  --certificate-identity-regexp 'https://github.com/cloudnative-ds/cnds/.*' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

## Niveau fonctionnel et image du DC

Deux images DC sont livrées, selon les deux façons dont Samba signe le NTP qu'exigent les clients
Windows (ADR 0001). Le choix est **manuel et par domaine** — l'opérateur ne sélectionne pas tout seul :

- **Défaut (`image.dc`)** — Samba stable, auto-compilé avec le KDC Heimdal embarqué. Sert le
  **MS-SNTP classique**, accepté par Windows jusqu'au niveau fonctionnel **2008 R2**. Sauvegarde et
  restauration marchent (Heimdal lit les clés directement dans `sam.ldb`). C'est la bonne image pour
  la plupart des domaines.
- **MS-SNTP Extended (`image.dcMSSNTP`)** — un fork Samba 4.26pre1 portant le patch #14757, associé
  au sidecar `chrony` à NTP signé. Requise pour les clients en niveau fonctionnel **≥ 2012** qui
  imposent l'authenticateur Extended. Opt-in par domaine via `SambaDomain.spec.image: dcMSSNTP`.

:::caution
Basculer un domaine vivant de l'image par défaut vers l'Extended est supporté, mais **il n'y a pas
de retour propre** : choisissez l'image Extended dès la création si vous visez FL ≥ 2012, pour que
vos clients aient une horloge signée dès le premier jour. Le split est temporaire — à l'arrivée de
#14757 en amont, une seule image servira les deux, `image.dc` la pointera, et `dcMSSNTP` disparaît.
:::

## Valeurs

| Valeur | Défaut | Description |
| --- | --- | --- |
| `image.operator` | `…/operator:v0.1.0` | Image de l'opérateur. Elle **porte aussi l'agent** injecté dans chaque pod DC et serveur de fichiers. À surcharger pour épingler par digest. |
| `image.dc` | `…/dc:v0.1.0` | Image par défaut du contrôleur de domaine (Samba DC, KDC Heimdal, NTP signé classique pour FL ≤ 2008 R2). |
| `image.dcMSSNTP` | `…/dc-mssntp:v0.1.0` | Image DC opt-in pour le **MS-SNTP Extended** (FL ≥ 2012) : à sélectionner par domaine via `SambaDomain.spec.image`. Voir [niveaux fonctionnels](#niveau-fonctionnel-et-image-du-dc). |
| `image.chrony` | `…/chrony:v0.1.0` | Sidecar NTP signé pour le chemin MS-SNTP Extended (l'image DC par défaut embarque chrony classique). |
| `image.fileServer` | `…/fileserver:v0.1.0` | Image du serveur de fichiers (Samba membre). |
| `image.radius` | `…/radius:v0.1.0` | Image du serveur RADIUS ([`SambaRadius`](/fr/reference/radius/)). |
| `image.ldapProxy` | `…/ldap-proxy:v0.1.0` | Image de la passerelle de fédération ([`SambaFederation` `spec.gateway`](/fr/reference/federation/)). |
| `image.updateServer` | `…/update-server:v0.1.0` | Image du serveur de mise à jour Windows (MS-WUSP, [`UpdateServer`](/fr/reference/updateserver/)). |
| `image.updateMirror` | `…/update-mirror:v0.1.0` | Image du miroir amont (MS-WSUSSS, zone Internet, [`UpdateMirror`](/fr/reference/updatemirror/)). |
| `image.pullPolicy` | `IfNotPresent` | Politique de tirage. |
| `watchNamespaces` | `[]` **(obligatoire)** | Namespaces gérés par l'opérateur. Il n'a **aucun droit à l'échelle du cluster** ; le chart crée dans chacun un RoleBinding vers son ClusterRole. Le chart refuse une liste vide. |
| `createNamespaces` | `[]` | Sous-ensemble de `watchNamespaces` que le chart crée lui-même. |
| `directoryResync` | `60s` | Période de reconvergence des objets d'annuaire (domaines `Managed`). |
| `clusterDNS` | `""` | DNS relayé par défaut par les DC (vide = premier nameserver du pod opérateur). |
| `replicaCount` | `1` | Réplicas de l'opérateur (un seul actif, élection de leader). |
| `resources` | 10m/64Mi … 500m/256Mi | Ressources du conteneur opérateur. |
| `affinity`, `nodeSelector`, `tolerations` | `{}` / `{}` / `[]` | Placement du pod opérateur. |
| `leaderElection` | `true` | Élection de leader. |
| `podDefaults.<type>` | dc/fileServer/ces/radius avec `requests == limits` | Defaults de ressources et d'ordonnancement **par type de pod géré**. |

### Ressources et QoS des pods gérés (`podDefaults`)

L'opérateur applique des **defaults par type** (`dc`, `fileServer`, `ces`, `radius`, `gmsa`,
`federation`, `rodc`) **sous** le `spec` de chaque CR : un `SambaDomain.spec` / `SambaFileServer.spec`
surcharge toujours. Précédence : **champ CR > default Helm du type > non défini**. Le chart rend ces
valeurs dans un ConfigMap monté dans l'opérateur.

- Les defaults livrent `requests == limits` : les pods managés sont en QoS **Guaranteed**, tous conteneurs compris (init et sidecar `chrony`).
- Une CR qui pose ses propres `resources` **remplace** le default en bloc, sans fusion par nom — une limite ne passe donc jamais sous sa requête. La QoS résultante dépend alors des valeurs de la CR.
- `runtimeClassName` (pour **Kata**) et `priorityClassName` se définissent de même, par type (Helm) ou par CR (`spec.scheduling.runtimeClassName`, `spec.scheduling.priorityClassName`).
- `podDefaults: {}` désactive tous les defaults : les pods repassent en **BestEffort**, sauf ce que les CR définissent.

## Ce que le chart installe

- Les **21 CRD** (`crds/`) : `SambaDomain`, `SambaDomainRO`, `SambaOrganizationalUnit`, `SambaUser`, `SambaGroup`, `SambaDNSRecord`, `SambaFileServer`, `SambaDomainBackup`, `SambaDomainRestore`, `SambaGroupPolicy`, `SambaTrustedCA`, `SambaCertEnrollment`, `SambaCertRevocation`, `SambaPasswordPolicy`, `SambaRadius`, `SambaGMSA`, `SambaServiceAccount`, `SambaFederation`, et le trio mises à jour Windows `UpdateMirror`/`UpdateServer`/`UpdateApproval`.
- Un **ClusterRole** pour l'opérateur, lié **uniquement par RoleBinding** dans chaque `watchNamespaces` (jamais de ClusterRoleBinding).
- Le **ClusterRole `cnds-dc-directory-role`** : l'opérateur ne le détient pas, il peut seulement le lier (verbe `bind` restreint) au compte de service d'un DC `Managed`.
- Le **ServiceAccount**, le **Role/RoleBinding d'élection de leader** (namespace de l'opérateur), et le **Deployment**.

Les CRD du dossier `crds/` ne sont pas supprimées par `helm uninstall` (comportement Helm) : elles sont additives.

L'opérateur ne voit et n'agit que dans les namespaces de `watchNamespaces`. Pour en ajouter un, incluez-le dans la valeur et réappliquez le chart. Voir le [modèle de sécurité](/fr/security/).

## Stockage

Aucun volume RWX : les bases de Samba reposent sur des verrous `fcntl`/`mmap`, déconseillés sur un système de fichiers réseau. Tous les volumes sont **bloc `ReadWriteOnce`**.

| Volume | Classe | Taille | Politique |
| --- | --- | --- | --- |
| DC (`SambaDomain`) | `spec.storage.storageClassName` (défaut cluster) | `spec.storage.size` (2Gi) | `spec.storage.reclaimPolicy` (`Retain`) |
| Partage (`SambaFileServer`) | `shares[].storage.storageClassName` (défaut cluster) | `shares[].storage.size` (2Gi) | conservé à la suppression du serveur |
| État du serveur de fichiers | défaut cluster | 1Gi | supprimé avec le serveur |
| Archive (`SambaDomainBackup`) | `spec.storage.storageClassName` (défaut cluster) | `spec.storage.size` (2Gi) | selon le propriétaire |

Quand aucune classe n'est précisée, le volume du DC, les volumes de partage, le volume d'état du serveur de fichiers et l'archive de sauvegarde sont provisionnés sur la StorageClass par défaut du cluster.

## Désinstallation (ordre à respecter)

Les ressources CNDS portent des **finalizers** que seul l'opérateur (ou l'agent d'un DC) sait retirer, après avoir nettoyé l'objet AD correspondant. **Il faut donc supprimer les CR avant de retirer l'opérateur**, sinon la suppression des namespaces se bloque (le finalizer ne peut plus être retiré).

Ordre propre, l'opérateur encore en place :

```bash
# 1. Supprimer les ressources samba (les SambaDomain en dernier : ils démotent/retirent leurs DC)
kubectl -n <ns> delete \
  sambafederations,sambaserviceaccounts,sambacertenrollments,sambaradiuses,sambagmsas,\
  sambafileservers,sambadomainrestores,sambadomainbackups,sambagrouppolicies,sambatrustedcas,\
  sambausers,sambagroups,sambaorganizationalunits,sambadnsrecords --all --wait
kubectl -n <ns> delete sambadomains --all --wait   # attendre la fin du teardown des DC

# 2. Puis seulement retirer l'opérateur
helm uninstall cnds -n cnds-system
```

Le [cycle de vie & mises à niveau](/fr/lifecycle/#demontage-teardown) détaille le démontage complet et son garde-fou, qui refuse de retirer l'opérateur tant qu'un domaine serait détruit en silence.

### Débloquer un namespace coincé (secours)

Si un namespace reste en `Terminating` parce qu'un CR samba garde un finalizer alors que l'opérateur/les DC ne sont plus là (par ex. `helm uninstall` lancé trop tôt), retirer les finalizers CNDS **avec tes droits cluster-admin**, objet par objet :

```bash
kubectl -n <ns> patch <kind>/<name> --type=merge -p '{"metadata":{"finalizers":[]}}'
```

Pour une passe unique sur tous les namespaces surveillés — **tant que la RBAC de l'opérateur est encore installée** — lance le subcommand `/manager strip-finalizers` via l'image de l'opérateur et son ServiceAccount (`cnds-controller-manager`, déjà autorisé à patcher les ressources `cnds.dev` dans les namespaces surveillés) :

```bash
kubectl apply -n cnds-system -f - <<'YAML'
apiVersion: batch/v1
kind: Job
metadata:
  name: strip-finalizers
spec:
  template:
    spec:
      serviceAccountName: cnds-controller-manager
      restartPolicy: Never
      containers:
        - name: strip
          image: ghcr.io/cloudnative-ds/cnds/operator:<version>
          command: ["/manager", "strip-finalizers"]
YAML
```

Si `helm uninstall` a déjà retiré le ServiceAccount et ses RoleBindings, cette forme n'a plus les droits — utilise la forme objet-par-objet ci-dessus.

Ce retrait ne supprime pas l'objet AD (il n'y a plus d'agent pour le faire) — mais à la désinstallation les DC et leurs volumes partent de toute façon, donc l'annuaire est détruit en entier : rien n'est orphelin.
