---
title: "UpdateServer"
---

> Subsystem overview: [Windows updates (WSUS replacement)](/en/windows-updates/). Storage, OCI backend, signing and observability: [Storage, OCI & signing](/en/reference/updates-storage/).

`UpdateServer` (`updsrv`) lives in the **isolated zone**: it is the MS-WUSP endpoint that Windows clients scan (`update-server` deployment + Service), reading the same destination the mirror writes. It is a permanent `Deployment`.

```yaml
apiVersion: cnds.dev/v1alpha1
kind: UpdateServer
metadata:
  name: corp
  namespace: ad
spec:
  storage:                                  # the SAME backend the mirror writes
    oci:
      repository: icr.example.com/updates/corp
      authSecretRef:
        name: icr-pull
      # caCertRef: {name: oci-ca}             # private CA (airgap): ConfigMap ca.crt
    # objectStorage: {bucketClass: ceph-bucket}          # (S3/OBC) the operator provisions the ObjectBucketClaim
    # objectStorage: {existingClaim: update-store-obc}   # …or reuse an existing ObjectBucketClaim
  serve:
    serviceType: LoadBalancer               # the IP the WUServer GPO targets
    port: 8530
    includeSuperseded: false                # see below
status:
  phase: Ready
  endpoint: "http://192.168.0.217:8530"     # ← GPO WUServer/WUStatusServer
  offeredUpdates: 1
```

In OCI mode, the server reads the `_catalog` artifact at startup (the whole index in ~2 requests), then pulls the metadata and content of an update on demand, over Range. The `storage` backend choice is detailed in [Storage, OCI & signing](/en/reference/updates-storage/).

`spec.hibernation: true` scales the server Deployment to **zero replicas** (storage, Service and approvals kept); dropping the field brings it back. See [Hibernation](/en/lifecycle/#hibernation).

`serve.includeSuperseded`: by default the server offers only the latest non-superseded revision of each update. To patch a very far-behind client, stuck below a *servicing checkpoint* whose latest cumulative is not directly installable, set `includeSuperseded: true` to also offer an intermediate superseded cumulative.

`serve.annotations`: annotations set on the client-facing Service (e.g. to pin the LoadBalancer IP via the CNI's IPAM).

## Cross-cutting fields

Common to both `UpdateServer` and `UpdateMirror`: `image` (container image, pinned by digest; empty = the default image configured on the operator); `scheduling` (`nodeSelector`/`affinity`/`tolerations`/`priorityClassName`/`runtimeClassName` of the pod); `resources` (requests/limits — budget ~1 Gi for the `update-mirror` pod).

## Provenance channel (`update-channel`)

In replicated airgap, the mirror writes a registry, which is replicated to another registry that the server reads. A lineage channel confirms that the server really serves this mirror's store. It is set as a label `cnds.dev/update-channel` on the `UpdateMirror` and on the `UpdateServer` (in YAML/GitOps or via the "Channel" field of the [web console](/en/console-web/)).

- The mirror stamps the channel value into the catalog (`index.channel`, which lives in the cosign-signed `_catalog` artifact): the operator reads the `UpdateMirror` label and passes `--update-channel` to the CronJob. `UpdateMirror.status.lastRun.channel` surfaces what is actually in the published catalog.
- The server re-reads the channel of the store it serves → `UpdateServer.status.channel`. The operator compares it to the server's label → condition `ChannelVerified` (`True`/Match, `False`/Mismatch if the served store comes from a different channel, absent if the server has no label).

Since the channel is in the signed artifact, a substituted or mis-replicated store is detected (wrong channel) and rejected (`requireSignature`). Empty channel everywhere = feature inactive.

## Directing machines to the server

The operator never sets a GPO. Create it via a `SambaGroupPolicy` (`registry` hive) linked to the target OU.

**1. Point the machine** (`Software\Policies\Microsoft\Windows\WindowsUpdate`):

- `WUServer` = `WUStatusServer` = the `UpdateServer`'s `status.endpoint` (verbatim, e.g. `http://192.168.0.217:8530`)
- `DoNotConnectToWindowsUpdateInternetLocations` = 1 (DWORD); under `…\AU`: `UseWUServer` = 1 (DWORD)

**2. Assign the group** (client-side targeting, for the rings), per OU:

- `…\WindowsUpdate`: `TargetGroupEnabled` = 1 (DWORD), `TargetGroup` = `"Pilote"` (the group name of the `UpdateApproval`)

This is HTTP over port 8530 (MS-WUSP over a trusted LAN). A fresh GPO may require several `gpupdate /force`.

:::note[Repointing a machine that already scanned another server → clear its WUA datastore]
A **new** machine pointed at this `UpdateServer` from the start (GPO applied before its first scan) works immediately. But a machine that has **already synchronized elsewhere** (Windows Update on the internet, or another WSUS) keeps, in its local datastore `C:\Windows\SoftwareDistribution\DataStore\DataStore.edb`, the cookies and identity of the previous server; after repointing it may evaluate applicability wrong and offer **no** updates (or `0x80248013 WU_E_DS_ROWEXISTS`). Force a clean datastore once:

```powershell
Stop-Service wuauserv,bits -Force
Rename-Item C:\Windows\SoftwareDistribution SoftwareDistribution.old
Start-Service bits,wuauserv            # the WUA rebuilds from the new server
```

Not needed for a fleet pointed at the WSUS by GPO from the start.
:::

The [web console](/en/console-web/) offers an assisted bridge: on an `UpdateServer`'s card, "Direct machines to this server…" opens a pre-filled `SambaGroupPolicy` form (`WUServer`/`WUStatusServer` = `status.endpoint`, `UseWUServer`, `DoNotConnectToWindowsUpdateInternetLocations`, and optionally `TargetGroupEnabled`/`TargetGroup`). Nothing is set without validation. The created GPO carries the annotation `cnds.dev/bridge-of: UpdateServer/<name>`; the server's card then lists the directed machines and flags a GPO that still points to an old address.

![Card of an update server](/assets/ui/maj-serveur.png)

![Bridge: pre-filled Windows Update GPO](/assets/ui/pont-gpo-mises-a-jour.png)

## Verify

The `UpdateServer` verifies the catalog's cosign signature at startup (`serve.verifyKeyRef`, see [Signing](/en/reference/updates-storage/)); the result is exposed in status:

```bash
kubectl -n <ns> get updateserver <name> \
  -o jsonpath='{.status.conditions[?(@.type=="SignatureVerified")].status}'
# True (reason Verified) — the server validated the signature before serving
```

A pointed client (GPO `WUServer` = `status.endpoint`) scans, is offered the approved applicable updates, downloads them in Range from the store, then installs them.
