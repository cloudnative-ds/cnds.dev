---
title: "Sauvegarde & restauration"
---

Trois ressources : [`SambaDomainBackup`](#sambadomainbackup) sauvegarde un domaine dans une archive, [`SambaDomainRestore`](#restauration) le recrée à partir d'une sauvegarde, et [`SambaScheduledBackup`](#sauvegardes-récurrentes-sambascheduledbackup) planifie des sauvegardes récurrentes avec rétention.

![Sauvegarde : SambaDomainBackup produit une archive .tar.bz2 sur PVC, poussée en option vers S3. Restauration : SambaDomainRestore lit une source (backupRef, fromS3 ou fromPVC) et recrée le domaine via un DC temporaire.](/assets/backup-restore-flow.svg)

## SambaDomainBackup

`SambaDomainBackup` (`cnds.dev/v1alpha1`, nom court `sdb`) sauvegarde un domaine dans une archive sur un volume (PVC) ou un bucket S3.

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaDomainBackup
metadata:
  name: corp-2026-11-16
  namespace: ad
spec:
  domainRef:
    name: corp
  storage:
    storageClassName: fast-block
    size: 2Gi
  # existingClaimName: mes-sauvegardes   # pour réutiliser un PVC
```

L'opérateur lance un Job qui exécute `samba-tool domain backup online` contre le contrôleur, en Kerberos. L'archive produite est cohérente.

### Statut

| Champ | Description |
| --- | --- |
| `claimName` | PVC contenant l'archive. |
| `fileName` | Nom de l'archive (`<nom>.tar.bz2`). |
| `domainSID` | SID capturé. |
| `completionTime` | Fin de la sauvegarde. |

La condition `Completed=True` est posée au succès.

### Pousser l'archive vers S3 (`spec.storageTarget`)

Pour que CNDS pousse l'archive vers un object storage S3, renseignez `spec.storageTarget`. Le Job de sauvegarde produit l'archive dans un *initContainer*, puis l'uploade (`aws s3 cp`) depuis un conteneur dédié qui monte les identifiants. L'opérateur référence le Secret sans jamais le lire.

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaDomainBackup
metadata:
  name: s3-nightly
  namespace: <NAMESPACE>
spec:
  domainRef:
    name: <DOMAIN>
  storage:  # PVC de travail (temporaire)
    storageClassName: <SC>
    size: 2Gi
  storageTarget:
    bucket: <BUCKET>
    region: <REGION>                 # ex. eu-west-1
    prefix: <PREFIX>                  # optionnel, ex. cnds → clé <PREFIX>/<nom>.tar.bz2
    endpoint: <URL>                   # optionnel, pour S3-compatible (MinIO, Ceph RGW…)
    credentialsSecretRef:
      name: <SECRET>
```

Le Secret porte les clés `AWS_ACCESS_KEY_ID` et `AWS_SECRET_ACCESS_KEY` :

```bash
kubectl create secret generic <SECRET> -n <NAMESPACE> \
  --from-literal=AWS_ACCESS_KEY_ID=… --from-literal=AWS_SECRET_ACCESS_KEY=…
```

L'identité n'a besoin que de `s3:PutObject` sur le bucket.

### Embarquer les manifestes (`spec.include`)

Une archive `backup online` ne contient que l'état du contrôleur (base + SYSVOL), pas les objets Kubernetes qui décrivent le domaine. `spec.include` choisit ce que la sauvegarde capture, en objets séparés :

| Valeur | Produit |
|---|---|
| `Data` | l'archive du contrôleur `<nom>.tar.bz2`. |
| `Manifests` | `<nom>-manifests.yaml` : le `SambaDomain` et ses CR du namespace (utilisateurs, groupes, GPO, serveurs de fichiers, enrôlements…), nettoyés de leurs champs runtime (`status`, `managedFields`, `uid`, finalizers…) et prêts au `kubectl apply` ; plus `<nom>-restore.yaml` (une `SambaDomainRestore` prête à appliquer, pointant l'archive, qui reprend le nom de DC d'origine) si `Data` est aussi inclus. |

Défaut : `[Data, Manifests]`. `Data` seul reproduit la sauvegarde classique du contrôleur ; `Manifests` seul produit un instantané déclaratif léger, sans `samba-tool` ni mot de passe admin.

```yaml
spec:
  domainRef:
    name: corp
  include: [Data, Manifests]        # défaut ; ou [Data] seul, ou [Manifests] seul
  storageTarget:
    bucket: …
    region: …
    credentialsSecretRef:
      name: …
```

Avec un `storageTarget`, les objets sont uploadés sous le même préfixe S3 ; sans, ils sont écrits sur le PVC d'archive.

La v1 capture toutes les CR Samba du namespace : elle suppose un domaine par namespace.

## Sauvegardes récurrentes (`SambaScheduledBackup`)

`SambaDomainBackup` est ponctuel. Pour des sauvegardes récurrentes, utilisez un **`SambaScheduledBackup`** (`cnds.dev/v1alpha1`, nom court `ssb`) : un cron qui crée des `SambaDomainBackup` horodatés et purge les anciens. C'est le pendant de `ScheduledBackup`/`Backup` chez CloudNativePG — pas de `CronJob` ni de `kubectl` à écrire.

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaScheduledBackup
metadata:
  name: corp-nightly
  namespace: ad
spec:
  schedule: "0 2 * * *"            # cron 5 champs, fuseau de l'opérateur (02:00 chaque jour)
  domainRef:
    name: corp
  # suspend: false                 # met en pause sans supprimer l'objet
  # immediate: true                # une sauvegarde dès la création, en plus du cron
  retention:
    maxBackups: 7                  # garde les 7 plus récents, supprime les plus anciens (cascade sur leur PVC)
  template:                        # le spec des SambaDomainBackup produits (domainRef vient d'au-dessus)
    storage:
      storageClassName: <SC>
      size: 2Gi
    storageTarget:                 # optionnel : pousse aussi chaque archive vers S3
      bucket: <BUCKET>
      region: <REGION>
      credentialsSecretRef:
        name: s3-creds
    # include: [Data, Manifests]   # défaut
```

Chaque `SambaDomainBackup` créé appartient (owner reference) au `SambaScheduledBackup` et porte le label `cnds.dev/scheduled-backup: <nom>`. `status.lastScheduleTime`, `status.nextScheduleTime` et `status.lastBackupName` suivent la planification.

:::note[Rétention]
`retention.maxBackups` purge les **objets `SambaDomainBackup`** possédés par la schedule au-delà des N plus récents ; leur PVC d'archive, s'il leur appartient, part en cascade. La purge des **objets S3** poussés par `storageTarget` n'est pas gérée par l'opérateur (object storage) — prévoyez une politique de cycle de vie sur le bucket.
:::

## Sauvegarde hors cluster

`SambaDomainBackup` produit une archive cohérente sur une PVC. CNDS ne la transporte pas hors cluster : ce rôle revient à votre outil de sauvegarde. Si vous perdez le cluster, et donc la PVC, seule une copie hors cluster de l'archive permet la reprise.

:::caution[Ne snapshotez jamais la PVC de données d'un contrôleur vivant]
Un snapshot de volume (Velero, CSI, Ceph…) d'un contrôleur en marche capture `sam.ldb` et les fichiers tdb/ldb en cours d'écriture, et produit une base incohérente. Seul `samba-tool domain backup` produit un état cohérent. Sauvegardez l'archive produite par `SambaDomainBackup`, jamais la PVC de l'annuaire.
:::

### Velero

Branchez un **hook pre-backup** qui déclenche une archive fraîche, puis faites sauvegarder par Velero la PVC d'archive (`status.claimName`) — pas la PVC de l'annuaire. La PVC d'archive porte les labels `app.kubernetes.io/managed-by: cnds` et `cnds.dev/backup: <nom du SambaDomainBackup>`.

```yaml
apiVersion: velero.io/v1
kind: Backup
spec:
  includedNamespaces: [ad]
  orLabelSelectors:
    - matchExpressions:
        - key: cnds.dev/backup  # toute PVC d'archive
          operator: Exists
  # + hook pre-backup qui crée/attend un SambaDomainBackup frais avant le snapshot
```

### restic / Plakar / Kopia

Montez la PVC d'archive (`status.claimName`) en lecture seule dans un pod de sauvegarde et poussez le `<nom>.tar.bz2` vers votre object storage ; déduplication, chiffrement et rétention sont gérés par l'outil. CNDS expose l'archive, l'outil la récupère.

<a id="restauration"></a>

## Restauration orchestrée (`SambaDomainRestore`)

Pour une reprise sur sinistre, appliquez un `SambaDomainRestore` pointant une sauvegarde : l'opérateur recrée tout le domaine.

:::caution[La restauration ne s'applique pas sur un domaine vivant]
Une restauration recrée le domaine **sur du neuf** (volume vide, DC temporaire, re-jonction sous le nom + IP d'origine) — elle ne « rembobine » pas un domaine en marche en place (AD est transactionnel, un backup ne s'y fusionne pas). Si le domaine cible **existe déjà et n'a pas été créé par cette restauration**, l'opérateur **refuse** (`SambaDomainRestore` passe en `Failed`, événement `TargetDomainExists`) pour ne pas perturber la production. Pour restaurer par-dessus, **supprimez d'abord** le `SambaDomain` et ses volumes d'annuaire.
:::

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaDomainRestore
metadata:
  name: dr-corp
  namespace: ad
spec:
  source:                          # où est la sauvegarde — backupRef, fromS3 ou fromPVC
    backupRef:
      name: corp-nightly
  requestID: "2026-11-22-1"        # anti-rejeu : une reprise terminée ne se relance pas
  restoredDCName: restored         # restauration RAPIDE sous ce nom de DC (voir ci-dessous)
  # restoreOriginalDCName: true    # …OU reprendre le nom de DC d'origine (plus lent) — exclusif de restoredDCName
  # targetDomain: corp             # optionnel : par défaut, le nom de DOMAINE lu dans le restore kit
  # restoreObjects: true           # (défaut) ré-applique aussi les CR du domaine
  # tempDCSet: restoretmp          # (défaut) jeu de DC temporaire, seulement en mode nom-d'origine
```

### Nom du DC restauré — et vitesse

Il faut **choisir** comment est nommé le DC restauré (le restore refuse de deviner) :

- **`restoredDCName: <nom>` — restauration RAPIDE (~2 min).** Le DC restaure directement sous ce **nouveau nom** : pas de DC temporaire, pas de bascule. Le domaine garde ses **données, son SID et tous ses objets** ; seul le **nom du DC** diffère de la sauvegarde. Les clients trouvent le DC par **découverte SRV** (pas par nom en dur) et les chemins GPO/SYSVOL utilisent le **nom de domaine**, donc c'est fonctionnellement transparent. Le nom choisi **ne peut pas** être celui de la sauvegarde (`samba-tool` refuse de restaurer sous un nom déjà présent, pour éviter un *USN rollback*).
- **`restoreOriginalDCName: true` — reprise du NOM D'ORIGINE (plus lent).** Le ballet : restaure sur un DC **temporaire**, libère le nom d'origine, **joint** un DC neuf sous ce nom + IP, puis retire le temporaire. « Rien n'a changé » — mais l'ajout d'un DC doit **converger** (compter plusieurs minutes, surtout si le réseau est capricieux). Mutuellement exclusif de `restoredDCName`.
- **Ni l'un ni l'autre, ou `restoredDCName` = le nom de la sauvegarde sans le flag → le restore est REFUSÉ** avec un message clair (choix délibéré imposé pour une reprise sur sinistre).

Identité : dans les deux cas le restore prend une **identité neuve** (SID/GUID/`invocationId`/`krbtgt` renouvelés) — souhaitable en DR (les vieux tickets Kerberos tombent).

À partir de `source`, l'opérateur trouve l'archive de données et le restore kit (le `SambaDomain` et ses CR), puis déroule une machine à états adossée au `status`, reprenable après un crash.

**Mode rapide (`restoredDCName`)** : `FetchKit` → `RestoreTemp` (restaure le DC sous le nouveau nom) → ré-application des CR du kit → `Completed`.

**Mode nom-d'origine (`restoreOriginalDCName`)** : `FetchKit` (pour `fromS3`/`fromPVC` : un Job tire les manifests du kit, l'opérateur lit le résultat et le matérialise en ConfigMap in-cluster — les identifiants S3 / la PVC restent dans le Job, l'opérateur n'y touche jamais ; no-op pour `backupRef`, le kit est déjà in-cluster) → `RestoreTemp` (contrôleur temporaire `restoretmp`, libère le nom d'origine) → `JoinFinal` (un contrôleur rejoint sous le nom + IP d'origine) → `Replicate` (réplication + SYSVOL) → `TransferFSMO` (transfert gracieux des rôles) → `VerifyFinal` → `DemoteTemp` (retrait du temporaire) → ré-application des CR du kit → `Completed`.

Les trois sources (`backupRef` | `fromS3` | `fromPVC`) sont équivalentes et donnent toutes une restauration **complète** (données + CR du domaine) : `backupRef` quand le cluster et la `SambaDomainBackup` sont là, `fromS3` quand seule la copie bucket survit (vraie reprise sur sinistre), `fromPVC` quand seule une archive sur volume survit (airgap sans object store).

Le domaine revient sous son nom et son IP d'origine, avec une identité neuve (SID/GUID/`krbtgt` renouvelés), et tous ses objets ré-appliqués. Suivez `status.phase` et `status.steps[]` (`kubectl get sambadomainrestore`, nom court `sdr`).

Le transfert FSMO gracieux exige un domaine `Managed` ; le kit porte le mode du domaine d'origine.

## Mécanisme interne (`spec.restore`)

`spec.restore` sur un `SambaDomain` est le **mécanisme bas niveau** que `SambaDomainRestore` pilote : il restaure le premier contrôleur depuis une archive au lieu de le provisionner (le domaine garde son `domainSID`). **Ne le posez pas vous-même.** L'opérateur refuse un `spec.restore` sur un domaine qui ne porte pas le label `cnds.dev/restore` (que seul `SambaDomainRestore` pose), car en direct il ne ramène que la **donnée** (l'annuaire contient le *résultat* des CR), **pas les CR** du domaine : vous obtiendriez des objets AD sans gestion, et les composants déployés par l'opérateur (serveurs de fichiers, enrôlement, fédération…) resteraient absents. Pour une restauration complète (données **+** CR), passez toujours par [`SambaDomainRestore`](#restauration) — qui accepte le même `source`.

Les trois formes de `source` ci-dessous (exactement une) sont le schéma commun de `spec.restore` **et** de `SambaDomainRestore.spec.source` :

### `backupRef` — un `SambaDomainBackup` in-cluster

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaDomain
metadata:
  name: corp-restored
  namespace: ad
spec:
  realm: CORP.EXAMPLE.ORG        # le realm du domaine sauvegardé
  netbiosName: CORP
  tls:
    issuerRef:
      name: corp-ca
      kind: Issuer
  restore:
    backupRef:
      name: corp-2026-11-16
```

### `fromS3` — directement depuis l'object storage

Quand le cluster est perdu (etcd, donc les objets `SambaDomainBackup`) mais que la copie S3 survit. Un initContainer tire l'archive avant la restauration ; aucun objet in-cluster n'est requis.

```yaml
spec:
  realm: CORP.EXAMPLE.ORG
  netbiosName: CORP
  tls:
    issuerRef:
      name: corp-ca
      kind: Issuer
  restore:
    fromS3:
      bucket: mes-backups
      region: eu-west-1
      # endpoint: https://minio.interne          # magasin S3-compatible
      key: backups/corp-2026-11-16.tar.bz2        # clé complète de l'objet
      credentialsSecretRef:  # AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY
        name: s3-creds
```

Le pull tourne dans le pod, non privilégié, et l'opérateur ne lit jamais le Secret.

### `fromPVC` — une archive déjà présente sur un volume

Pour une archive que vous avez re-déposée, ou une PVC d'archive qui a survécu alors que son `SambaDomainBackup` a disparu.

```yaml
  restore:
    fromPVC:
      claimName: mon-archive
      fileName: corp-2026-11-16.tar.bz2
```

:::caution[Reproduire le niveau fonctionnel]
La `SambaDomain` de restauration doit déclarer le même `spec.functionalLevel` que le domaine sauvegardé (p. ex. `2016`). Sinon le contrôleur restauré refuse de démarrer : `Refusing to start … 'ad dc functional level' maps to 4, which is less than the domain functional level of 7`.
:::

Le DNS du contrôleur restauré est réparé automatiquement au démarrage : krb5.conf propre, amorçage de l'apex de zone, puis `samba_dnsupdate` (GSS-TSIG) enregistre l'enregistrement A et les SRV. Les clients le trouvent par découverte SRV, et un second contrôleur peut le rejoindre.

## Vérifier

Après une sauvegarde vers S3, l'archive et le restore kit (manifestes + CR de restauration) apparaissent sous le préfixe :

```bash
aws s3 ls s3://<bucket>/<prefix>/
# <nom>.tar.bz2   <nom>-manifests.yaml   <nom>-restore.yaml
```

Une restauration (`fromS3`) rejoue l'archive : les comptes et le **SID de domaine** sont identiques à l'origine — preuve que c'est le même domaine restauré, pas un domaine neuf.

```bash
kubectl -n <ns> exec <dc-restauré> -c samba -- samba-tool user show alice --attributes=objectSid
# même objectSid (préfixe de domaine + RID) que sur le domaine source
```
