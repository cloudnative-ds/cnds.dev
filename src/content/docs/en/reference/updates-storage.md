---
title: "Storage, OCI & signing"
---

> Subsystem overview: [Windows updates (WSUS replacement)](/en/windows-updates/). Resources: [UpdateMirror](/en/reference/updatemirror/), [UpdateServer](/en/reference/updateserver/), [UpdateApproval](/en/reference/updateapproval/).

This page covers what `UpdateMirror` (write) and `UpdateServer` (read) share: the storage destinations, the OCI backend, catalog signing, and the subsystem's observability/security.

## Destinations (`storage`)

`storage` selects exactly one backend, served over HTTP Range (required by BITS and the WUA):

| backend | `UpdateMirror` | `UpdateServer` | notes |
|---|:--:|:--:|---|
| **`objectStorage`** (S3/Ceph via ObjectBucketClaim) | ✓ | ✓ | `index.json` + `meta/<guid>.xml` + `content/<file>` |
| **`oci`** (OCI registry) | ✓ | ✓ | 1 update = 1 artifact; catalog `_catalog`; see below |
| **local PVC** / `--local-dir` | — (CLI only) | ✓ (pre-loaded) | `index.json`/`meta/`/`content/` tree |

The mirror writes a single destination from the Microsoft URL; the server reads the same destination. Crossing the airgap is the replication of this destination between zones (OCI registry replication `oras cp`/Zot/Harbor, S3 bucket sync, or physical media); it is an ops gesture, not orchestrated by the operator. In half-airgap, mirror and server target the same destination, without replication.

## OCI backend

The OCI backend makes the registry the store, via oras-go (daemonless, no dedicated product-registry):

- **1 update = 1 OCI artifact** tagged by its GUID: config = the structured `Entry` (`application/vnd.cnds.update.config.v1+json`), layers = the metadata XML (`…metadata.v1+xml`) and the raw `.cab` (`application/vnd.microsoft.update.cab`), annotations = the immutable facts (`dev.cnds.update.kb/title/supersedes/…`).
- **`_catalog` artifact** = the complete index and the blob digests (metadata by GUID, content by name): the server rebuilds its catalog in 2 requests instead of a GET per update.
- The `.cab` is pushed raw (no gzip) and served as-is over Range. Integrity comes from registry replication (native sha256) and the cosign signature.

## Signature (cosign, OCI 1.1 referrer)

The mirror signs the published catalog, the isolated zone verifies it before serving. CNDS calls cosign's own code: the artifact is identical to what `cosign sign` produces, so Harbor (≥ 2.15) and zot display it as `signature.cosign`, and `cosign verify` validates it. The signature is an OCI 1.1 referrer attached to the `_catalog`, not the legacy `.sig` tag. A single signature covers the whole store (the catalog references all content by sha256 digest).

The signature is key-based and airgap-native: no Fulcio, no Rekor, no network beyond the registry. Generate the pair: `cosign generate-key-pair k8s://<ns>/cosign-updates` (creates a Secret `cosign.key`/`cosign.pub`/`cosign.password`).

```yaml
# UpdateMirror
spec:
  signing:
    keyRef:  # Secret: cosign.key (+ cosign.password)
      name: cosign-updates
---
# UpdateServer
spec:
  serve:
    verifyKeyRef:  # Secret: cosign.pub
      name: cosign-pub
    requireSignature: true              # refuse to serve if unsigned / invalid
```

- **Mirror** (`spec.signing.keyRef`): Secret of the private key. The operator mounts it as a file (`/etc/cosign`, never `k8s://` — the mirror keeps zero API access) and passes `--sign-key` + `COSIGN_PASSWORD`. After each successful OCI synchronization, it signs `<repo>:_catalog`.
- **Server** (`spec.serve.verifyKeyRef` + `requireSignature`): Secret of the public key (`cosign.pub`), mounted at `/etc/cosign-verify`. The server verifies the signature at startup, before serving. With `requireSignature: true` it refuses to serve an absent or invalid signature (fail-closed); otherwise it warns and serves.

:::danger[An OCI store is ALWAYS signed and verified — otherwise use S3]
Serving unverified registry content is refused by design (2026+: an unsigned registry is one trust link too many). CNDS **enforces at `apply`** (CEL validation, explicit messages):

- `UpdateMirror` with `storage.oci` ⟹ `spec.signing` is **mandatory** (the catalog is cosign-signed).
- `UpdateServer` with `storage.oci` ⟹ `serve.verifyKeyRef` + `serve.requireSignature: true` are **mandatory** (fail-closed verification at startup).

A signature is only worth anything over an integrity-protected transport: pushed/read in the clear (HTTP), a MITM swaps catalog **and** signature together. So **`storage.oci.plainHTTP: true` is incompatible with signing** (rejected) — and since OCI requires signing, an OCI registry must be **TLS** (give it a cert, point `storage.oci.caCertRef` at its CA).

No TLS / cannot sign? → **`storage.objectStorage` (S3)**, whose integrity comes from the bucket (no cosign). That is the only unsigned path.
:::

When `verifyKeyRef` is set, the server surfaces `UpdateServer.status.signature` — `{mode: verify|require, verified, digest, checkedAt, error}` — and a condition `SignatureVerified` (`True`/Verified, or `False`/VerificationFailed with the error). On the mirror side, `UpdateMirror.status.lastRun.signedDigest` carries the digest of the signed `_catalog` and `status.lastRun.signedAt` the date it was first observed; empty = unsigned catalog.

Both sides expose the digest of the `_catalog` — `UpdateServer.status.catalogDigest` on the server side, `UpdateMirror.status.lastRun.catalogDigest` on the mirror side. Equal digests = the server serves exactly the published catalog; different = replication lagging. This is the airgap freshness signal, valid for any server, signed or not.

:::caution[The registry must be HTTPS to sign/verify]
cosign requires the registry over HTTPS: after finding the referrer, it makes a sub-request over HTTPS, regardless of `--oci-plain-http`. A plain-HTTP registry can therefore neither sign nor verify. Harbor/zot registries are HTTPS. For an in-cluster registry, bring it up over HTTPS (for example zot + cert-manager). With a public CA, the system roots are enough; with a private CA (airgap), declare `caCertRef` (CRD) or `--oci-cacert` (CLI) so that mirror and server trust the internal CA.
:::

Signature = an OCI-only concern (S3 and local have no registry to attach a referrer to). If the registry does not expose the `/referrers` API (old `registry:2`), cosign writes a transparent fallback tag.

On the registry side, the signature is an **OCI 1.1 referrer** of the catalog, listed by the standard referrers API:

```bash
curl -s --cacert ca.crt https://<registry>/v2/<repo>/referrers/<_catalog-digest> | grep artifactType
# "artifactType":"application/vnd.dev.cosign.artifact.sig.v1+json"
```

## Observability

- **`update-server`** (Deployment): Prometheus metrics on the `update-metrics` port (9100, scraped by the `agentPodMonitor`) — `cnds_update_up`, `_offered_updates`, `_clients_total`, `_content_requests_total`, `_content_bytes_total`… The operator aggregates `cnds_component_ready{component="updateserver"}`.
- **`update-mirror`** (CronJob): slog JSON logs; the `mirror run complete` event carries the counters (`categories`, `updates`, `software`, `content_files`, `content_bytes`, `duration_s`), usable by Loki or a SIEM. Prometheus metrics of a batch job: via Pushgateway (option).

## Security

- Each component (`update-server`, `update-mirror`) has its own `FROM scratch` image (one binary, no shell), non-root, read-only rootfs.
- The mirror only does outgoing TLS to Microsoft, validated against a scoped CA bundle (`sslCertBundleRef`), not the system trust.
- End-to-end integrity rests on the Microsoft Authenticode signature of the `.cab`, verified by the machine's WUA at install, independently of the transport. The server only serves Microsoft-signed payloads; the `CommandLineInstallation` handler is never served.
- Store provenance rests on the cosign signature of the catalog (OCI 1.1 referrer): the isolated zone refuses (`requireSignature`) a catalog not signed by the mirror's key.
