---
title: "Backup & restore"
---

Two resources: [`SambaDomainBackup`](#sambadomainbackup) backs up a domain into an archive, [`SambaDomainRestore`](#restauration) recreates it from a backup.

## SambaDomainBackup

`SambaDomainBackup` (`cnds.dev/v1alpha1`, short name `sdb`) backs up a domain into an archive on a volume (PVC) or an S3 bucket.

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
  # existingClaimName: mes-sauvegardes   # to reuse a PVC
```

The operator launches a Job that runs `samba-tool domain backup online` against the DC, over Kerberos. The resulting archive is consistent.

### Status

| Field | Description |
| --- | --- |
| `claimName` | PVC containing the archive. |
| `fileName` | Archive name (`<name>.tar.bz2`). |
| `domainSID` | Captured SID. |
| `completionTime` | End of the backup. |

The condition `Completed=True` is set on success.

### Pushing the archive to S3 (`spec.storageTarget`)

For CNDS to push the archive to an S3 object storage, fill in `spec.storageTarget`. The backup Job produces the archive in an *initContainer*, then uploads it (`aws s3 cp`) from a dedicated container that mounts the credentials. The operator references the Secret without ever reading it.

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaDomainBackup
metadata:
  name: s3-nightly
  namespace: <NAMESPACE>
spec:
  domainRef:
    name: <DOMAIN>
  storage:  # working PVC (temporary)
    storageClassName: <SC>
    size: 2Gi
  storageTarget:
    bucket: <BUCKET>
    region: <REGION>                 # e.g. eu-west-1
    prefix: <PREFIX>                  # optional, e.g. cnds → key <PREFIX>/<name>.tar.bz2
    endpoint: <URL>                   # optional, for S3-compatible (MinIO, Ceph RGW…)
    credentialsSecretRef:
      name: <SECRET>
```

The Secret carries the keys `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`:

```bash
kubectl create secret generic <SECRET> -n <NAMESPACE> \
  --from-literal=AWS_ACCESS_KEY_ID=… --from-literal=AWS_SECRET_ACCESS_KEY=…
```

The identity only needs `s3:PutObject` on the bucket.

### Embedding the manifests (`spec.include`)

A `backup online` archive contains only the DC state (database + SYSVOL), not the Kubernetes objects that describe the domain. `spec.include` chooses what the backup captures, as separate objects:

| Value | Produces |
|---|---|
| `Data` | the DC archive `<name>.tar.bz2`. |
| `Manifests` | `<name>-manifests.yaml`: the `SambaDomain` and its namespace CRs (users, groups, GPOs, file servers, enrollments…), cleaned of their runtime fields (`status`, `managedFields`, `uid`, finalizers…) and ready for `kubectl apply`; plus `<name>-restore.yaml` (a ready-to-apply `SambaDomainRestore` pointing at the archive, reclaiming the original DC name) if `Data` is also included. |

Default: `[Data, Manifests]`. `Data` alone reproduces the classic DC backup; `Manifests` alone produces a lightweight declarative snapshot, without `samba-tool` or an admin password.

```yaml
spec:
  domainRef:
    name: corp
  include: [Data, Manifests]        # default; or [Data] alone, or [Manifests] alone
  storageTarget:
    bucket: …
    region: …
    credentialsSecretRef:
      name: …
```

With a `storageTarget`, the objects are uploaded under the same S3 prefix; without it, they are written to the archive PVC.

v1 captures all the Samba CRs in the namespace: it assumes one domain per namespace.

## Recurring backups

`SambaDomainBackup` is one-shot — one object for one backup, with no `schedule` field. For recurring backups, create a Kubernetes `CronJob` that applies a timestamped `SambaDomainBackup`:

```yaml
apiVersion: batch/v1
kind: CronJob
metadata:
  name: corp-backup-nightly
  namespace: ad
spec:
  schedule: "0 2 * * *"              # 02:00 every day
  concurrencyPolicy: Forbid
  jobTemplate:
    spec:
      template:
        spec:
          serviceAccountName: backup-creator   # SA allowed to create SambaDomainBackup
          restartPolicy: OnFailure
          containers:
            - name: create-backup
              image: <image-with-kubectl>
              command: [sh, -c]
              args:
                - |
                  cat <<EOF | kubectl apply -f -
                  apiVersion: cnds.dev/v1alpha1
                  kind: SambaDomainBackup
                  metadata:
                    name: corp-$(date +%Y%m%d-%H%M)
                    namespace: ad
                  spec:
                    domainRef:
                      name: corp
                    storage:
                      storageClassName: <SC>
                      size: 2Gi
                    storageTarget:
                      bucket: <BUCKET>
                      region: <REGION>
                      credentialsSecretRef:
                        name: s3-creds
                  EOF
```

The `backup-creator` `ServiceAccount` needs a `Role` allowing `create`, `get` and `list` on `sambadomainbackups.cnds.dev` in the namespace. Retention — purging old `SambaDomainBackup` objects and S3 objects — is not managed by the operator; plan for it.

## Off-cluster backup

`SambaDomainBackup` produces a consistent archive on a PVC. CNDS does not carry it off-cluster: that role belongs to your backup tool. If you lose the cluster, and therefore the PVC, only an off-cluster copy of the archive allows recovery.

:::caution[Never snapshot the data PVC of a live DC]
A volume snapshot (Velero, CSI, Ceph…) of a running DC captures `sam.ldb` and the tdb/ldb files mid-write, and produces an inconsistent database. Only `samba-tool domain backup` produces a consistent state. Back up the archive produced by `SambaDomainBackup`, never the directory PVC.
:::

### Velero

Wire up a **pre-backup hook** that triggers a fresh archive, then have Velero back up the archive PVC (`status.claimName`) — not the directory PVC. The archive PVC carries the labels `app.kubernetes.io/managed-by: cnds` and `cnds.dev/backup: <SambaDomainBackup name>`.

```yaml
apiVersion: velero.io/v1
kind: Backup
spec:
  includedNamespaces: [ad]
  orLabelSelectors:
    - matchExpressions:
        - key: cnds.dev/backup  # any archive PVC
          operator: Exists
  # + pre-backup hook that creates/waits for a fresh SambaDomainBackup before the snapshot
```

### restic / Plakar / Kopia

Mount the archive PVC (`status.claimName`) read-only in a backup pod and push the `<name>.tar.bz2` to your object storage; deduplication, encryption and retention are handled by the tool. CNDS exposes the archive, the tool retrieves it.

<a id="restauration"></a>

## Orchestrated restore (`SambaDomainRestore`)

For a disaster recovery, apply a `SambaDomainRestore` pointing at a backup: the operator recreates the whole domain.

:::caution[A restore does not apply over a live domain]
A restore recreates the domain **from scratch** (empty volume, re-join under a chosen or original DC name) — it does not "rewind" a running domain in place (AD is transactional; a backup does not merge into it). If the target domain **already exists and was not created by this restore**, the operator **refuses** (`SambaDomainRestore` goes to `Failed`, event `TargetDomainExists`) so production is not disturbed. To restore over it, **delete** the `SambaDomain` and its directory volumes first.
:::

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaDomainRestore
metadata:
  name: dr-corp
  namespace: ad
spec:
  source:                          # where the backup is — backupRef, fromS3 or fromPVC
    backupRef:
      name: corp-nightly
  requestID: "2026-11-22-1"        # anti-replay: a completed restore does not re-run
  restoredDCName: restored         # FAST restore under this DC name (see below)
  # restoreOriginalDCName: true    # …OR reclaim the original DC name (slower) — exclusive with restoredDCName
  # targetDomain: corp             # optional: by default, the DOMAIN name read from the restore kit
  # restoreObjects: true           # (default) also re-applies the domain's CRs
  # tempDCSet: restoretmp          # (default) temporary DC set, only in original-name mode
```

### Restored DC name — and speed

You must **choose** how the restored DC is named (the restore refuses to guess):

- **`restoredDCName: <name>` — FAST restore (~2 min).** The DC restores directly under this **new name**: no temporary DC, no rename dance. The domain keeps its **data, SID and all its objects**; only the **DC's name** differs from the backup. Clients find the DC through **SRV discovery** (not a hard-coded name) and GPO/SYSVOL paths use the **domain name**, so it is functionally transparent. The chosen name **cannot** be the backup's own (`samba-tool` refuses to restore under a name already in the backup, to avoid a *USN rollback*).
- **`restoreOriginalDCName: true` — reclaim the ORIGINAL name (slower).** The dance: restore onto a **temporary** DC, free the original name, **join** a fresh DC under that name + IP, then remove the temporary. "Nothing changed" — but adding a DC must **converge** (several minutes, especially on a flaky network). Mutually exclusive with `restoredDCName`.
- **Neither one, or `restoredDCName` = the backup's own name without the flag → the restore is REFUSED** with a clear message (a deliberate choice is required for a disaster recovery).

Identity: in both cases the restore takes a **fresh identity** (SID/GUID/`invocationId`/`krbtgt` rotated) — desirable in DR (old Kerberos tickets fall away).

From `source`, the operator finds the data archive and the restore kit (the `SambaDomain` and its CRs), then runs a `status`-backed state machine, resumable after a crash.

**Fast mode (`restoredDCName`)**: `FetchKit` → `RestoreTemp` (restores the DC under the new name) → re-application of the kit's CRs → `Completed`.

**Original-name mode (`restoreOriginalDCName`)**: `FetchKit` (for `fromS3`/`fromPVC`: a Job pulls the kit manifests, the operator reads the result and materialises it as an in-cluster ConfigMap — the S3 credentials / the PVC stay inside the Job, the operator never touches them; no-op for `backupRef`, the kit is already in-cluster) → `RestoreTemp` (temporary DC `restoretmp`, frees the original name) → `JoinFinal` (a DC joins under the original name + IP) → `Replicate` (replication + SYSVOL) → `TransferFSMO` (graceful transfer of the roles) → `VerifyFinal` → `DemoteTemp` (removal of the temporary) → re-application of the kit's CRs → `Completed`.

The three sources (`backupRef` | `fromS3` | `fromPVC`) are equivalent and all give a **complete** restore (data + the domain's CRs): `backupRef` when the cluster and the `SambaDomainBackup` are there, `fromS3` when only the bucket copy survives (true disaster recovery), `fromPVC` when only an archive on a volume survives (airgap with no object store).

Track `status.phase` and `status.steps[]` (`kubectl get sambadomainrestore`, short name `sdr`). The graceful FSMO transfer (original-name mode) requires a `Managed` domain; the kit carries the original domain's mode.

## Internal mechanism (`spec.restore`)

`spec.restore` on a `SambaDomain` is the **low-level mechanism** that `SambaDomainRestore` drives: it restores the first DC from an archive instead of provisioning it (the domain keeps its `domainSID`). **Do not set it yourself.** The operator refuses a `spec.restore` on a domain that does not carry the `cnds.dev/restore` label (which only `SambaDomainRestore` sets), because on its own it only brings back the **data** (the directory holds the *result* of the CRs), **not the CRs** themselves: you would get managed-looking AD objects with no managers, and the operator-deployed components (file servers, enrollment, federation…) would be missing. For a complete restore (data **+** CRs), always go through the **`SambaDomainRestore`** above — which takes the same `source`.

The three `source` shapes below (exactly one) are the common schema of `spec.restore` **and** of `SambaDomainRestore.spec.source`:

### `backupRef` — an in-cluster `SambaDomainBackup`

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaDomain
metadata:
  name: corp-restored
  namespace: ad
spec:
  realm: CORP.EXAMPLE.ORG        # the realm of the backed-up domain
  netbiosName: CORP
  tls:
    issuerRef:
      name: corp-ca
      kind: Issuer
  restore:
    backupRef:
      name: corp-2026-11-16
```

### `fromS3` — directly from object storage

When the cluster is lost (etcd, and therefore the `SambaDomainBackup` objects) but the S3 copy survives. An initContainer pulls the archive before the restore; no in-cluster object is required.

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
      bucket: my-backups
      region: eu-west-1
      # endpoint: https://minio.interne          # S3-compatible store
      key: backups/corp-2026-11-16.tar.bz2        # full key of the object
      credentialsSecretRef:  # AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY
        name: s3-creds
```

The pull runs in the pod, unprivileged, and the operator never reads the Secret.

### `fromPVC` — an archive already present on a volume

For an archive you have re-deposited, or an archive PVC that survived while its `SambaDomainBackup` disappeared.

```yaml
  restore:
    fromPVC:
      claimName: my-archive
      fileName: corp-2026-11-16.tar.bz2
```

:::caution[Reproduce the functional level]
The restore `SambaDomain` must declare the same `spec.functionalLevel` as the backed-up domain (e.g. `2016`). Otherwise the restored DC refuses to start: `Refusing to start … 'ad dc functional level' maps to 4, which is less than the domain functional level of 7`.
:::

The restored DC's DNS is repaired automatically at startup: a clean krb5.conf, bootstrapping of the zone apex, then `samba_dnsupdate` (GSS-TSIG) registers the A record and the SRVs. Clients find it through SRV discovery, and a second DC can join it.

## Verify

After a backup to S3, the archive and the restore kit (manifests + restore CR) appear under the prefix:

```bash
aws s3 ls s3://<bucket>/<prefix>/
# <name>.tar.bz2   <name>-manifests.yaml   <name>-restore.yaml
```

A restore (`fromS3`) replays the archive: the accounts and the **domain SID** are identical to the origin — proof it is the same domain restored, not a fresh one.

```bash
kubectl -n <ns> exec <restored-dc> -c samba -- samba-tool user show alice --attributes=objectSid
# same objectSid (domain prefix + RID) as on the source domain
```
