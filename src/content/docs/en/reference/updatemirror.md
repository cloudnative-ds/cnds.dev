---
title: "UpdateMirror"
---

> Subsystem overview: [Windows updates (WSUS replacement)](/en/windows-updates/). Storage, OCI backend, signing and observability: [Storage, OCI & signing](/en/reference/updates-storage/).

`UpdateMirror` (`updmir`) lives in the **Internet zone**: it mirrors the metadata and content from Microsoft (MS-WSUSSS) and writes them directly to the chosen destination. It is a `CronJob` (updates arrive in waves; a periodic pull is enough).

```yaml
apiVersion: cnds.dev/v1alpha1
kind: UpdateMirror
metadata:
  name: corp
  namespace: ad
spec:
  upstream:                                 # WHAT to mirror from Microsoft
    products:        ["Microsoft Server operating system-21H2"]
    classifications: ["Security Updates", "Critical Updates"]
    sslCertBundleRef:  # Secret: « Microsoft Root CA 2011 » bundle (TLS to MS)
      name: ms-root-ca
    schedule: "17 3 * * *"                  # cron (default: night)
  storage:                                  # WHERE to write (direct) — ONE backend
    oci:                                    #   (a) OCI registry
      repository: icr.example.com/updates/corp
      authSecretRef:  #   dockerconfigjson (registry creds)
        name: icr-pull
      plainHTTP: false
    # objectStorage: {bucketClass: ceph-bucket}   # (b) S3 bucket (OBC)
```

The selection is `upstream.products` × `upstream.classifications`; it is Microsoft that classifies the updates (CNDS passes the category GUIDs, the Microsoft server returns the members). The mirror streams the `.cab` from the Microsoft CDN URL directly into the destination (sha256 computed on the fly, Microsoft SHA1 verified in the stream), without a temporary file. In OCI mode the CronJob has no bucket; in S3 mode it receives the OBC environment.

The `storage` backend choice (S3 / OCI / PVC) and its behavior are detailed in [Storage, OCI & signing](/en/reference/updates-storage/).

**Cross-cutting fields** (common to `UpdateMirror` and `UpdateServer`): `image`, `scheduling`, `resources` — see [UpdateServer](/en/reference/updateserver/#cross-cutting-fields). Budget ~1 Gi for the `update-mirror` pod.

## Incremental synchronization

At the start of a run, the mirror reads the already-published index and passes its MS-WSUSSS anchors to Microsoft, which returns only what has changed since the last run. Unchanged entries are reused, neither re-downloaded nor re-pushed; only the delta is processed. A blank destination (no anchor) gives a full synchronization, through the same code. The anchor is the protocol's delta cursor: a new update of the month always comes back in the delta. A re-run thus goes from ~12 min to a few dozen seconds. `--resync-categories`, or the absence of an index, forces a full synchronization.

The CBS metadata of a large cumulative is voluminous once decompressed. The mirror fetches it in small batches; plan for ~1 Gi for the `update-mirror` pod.

## Retention of superseded payloads (`spec.retention`)

Each new cumulative supersedes older ones, whose payload becomes dead weight. The retention GC deletes the payload (`.cab`) of a superseded update, never its metadata: the supersedence tree and the client-side applicability evaluation remain intact.

```yaml
# UpdateMirror
spec:
  retention:
    keepSupersededFor: 90d     # GC the payload superseded for > 90 days
                               # (empty/absent = keep everything, no GC — the default)
```

- The window is measured from the publication date of the superseding update. An update of unknown date is never GC'd. Formats: `90d`, `12w`, `720h` (a bare number means days).
- Compatible with `includeSuperseded`: choose `keepSupersededFor` greater than or equal to the age of the oldest machine to catch up.
- The catalog immediately stops referencing the payload. In **S3 / local**, the object is deleted right away. In **OCI**, the payload is dereferenced (the artifact is re-pushed without its content layer); since registries do not everywhere allow a blob `DELETE` (often HTTP 405), the orphaned blob is reclaimed by the registry's GC (Harbor scheduled, zot online…). Plan this GC registry-side to free the space.

The GC deletes data; it only runs if `keepSupersededFor` is set.

## Standalone CLI (full airgap without operator)

The `update-mirror` binary is drivable on its own: `update-mirror run [--config file.yaml]`. Without `--config` it reads `/etc/update-mirror/config.yaml` if it exists, otherwise the flags and the environment. The file is the standalone equivalent of the CRD; explicit flags take precedence.

```yaml
# config.yaml
upstream:
  products:        ["Microsoft Server operating system-21H2"]
  classifications: ["Security Updates"]
  caBundle: /etc/ssl/ms/ca-bundle.pem       # disk path (not a Secret)
storage:
  oci:
    repository: registry.interne/updates/corp
    plainHTTP: false
  # local: {dir: /var/lib/updates}          # write to local disk (full-airgap seed)
  # s3: {}                                   # use the bucket env (OBC)
```

Subcommands: `run` (mirror to the destination), `inspect` (summary of an S3 store's index), `diag` (`--auth-only` / `--s3-selftest`). The credentials stay outside the file (dockerconfigjson `--oci-auth-file`, or `OCI_USERNAME`/`OCI_PASSWORD`; bucket via the OBC environment). Signature: `--sign-key <file|env://VAR|k8s://ns/secret>` + `COSIGN_PASSWORD`; on the server side `update-server --verify-key <...> [--require-signature]`.
