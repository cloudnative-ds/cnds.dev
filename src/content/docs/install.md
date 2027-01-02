---
title: "Installation (Helm chart)"
---

The operator ships as a signed Helm chart on GitHub Container Registry. The only value you
**must** set is `watchNamespaces` — the operator has no cluster-wide rights and refuses to
start without at least one namespace to manage.

```bash
helm install cnds oci://ghcr.io/cloudnative-ds/cnds/cnds --version 0.1.0 \
  -n cnds-system --create-namespace \
  --set watchNamespaces='{ad}' --set createNamespaces='{ad}'
```

This pulls every component image at the matching release tag (`:v0.1.0`) from
`ghcr.io/cloudnative-ds/cnds/*` — all public. For an air-gapped or regulated cluster, pin each
image by digest with `--set image.operator=…@sha256:…` (see the values below); the operator
and DC images are the only ones a minimal single-controller install pulls.

The chart is signed with keyless cosign; verify it before install if your policy requires it:

```bash
cosign verify ghcr.io/cloudnative-ds/cnds/cnds:0.1.0 \
  --certificate-identity-regexp 'https://github.com/cloudnative-ds/cnds/.*' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

## Functional level and the DC image

Two DC images ship, matching the two ways Samba signs the NTP that Windows clients require
(ADR 0001). The choice is **manual and per domain** — the operator does not auto-select:

- **Default (`image.dc`)** — Samba stable, self-compiled with the embedded Heimdal KDC. Serves
  **classic MS-SNTP**, which Windows accepts up to functional level **2008 R2**. Backup/restore
  work (Heimdal reads keys straight from `sam.ldb`). This is the right image for most domains.
- **MS-SNTP Extended (`image.dcMSSNTP`)** — a Samba 4.26pre1 fork carrying patch #14757, paired
  with the signed-NTP `chrony` sidecar. Required for clients at functional level **≥ 2012** that
  enforce the Extended authenticator. Opt in per domain with `SambaDomain.spec.image: dcMSSNTP`.

:::caution
Switching a live domain from the default image to the Extended one is supported, but **there is
no clean path back**: pick the Extended image at creation if you target FL ≥ 2012, so your
clients keep a signed clock from day one. The split is temporary — once #14757 lands upstream a
single image will serve both, `image.dc` will point to it, and `dcMSSNTP` disappears.
:::

## Values

| Value | Default | Description |
| --- | --- | --- |
| `image.operator` | `…/operator:v0.1.0` | Operator image. It **also carries the agent** injected into every DC and file server pod. Override to pin by digest. |
| `image.dc` | `…/dc:v0.1.0` | Default domain controller image (Samba DC, Heimdal KDC, classic signed NTP for FL ≤ 2008 R2). |
| `image.dcMSSNTP` | `…/dc-mssntp:v0.1.0` | Opt-in DC image for **MS-SNTP Extended** (FL ≥ 2012): select it per domain with `SambaDomain.spec.image`. See [functional levels](#functional-level-and-the-dc-image). |
| `image.chrony` | `…/chrony:v0.1.0` | Signed-NTP sidecar for the MS-SNTP Extended path (the default DC image bundles classic chrony). |
| `image.fileServer` | `…/fileserver:v0.1.0` | File server image (Samba member). |
| `image.radius` | `…/radius:v0.1.0` | RADIUS server image ([`SambaRadius`](/reference/radius/)). |
| `image.ldapProxy` | `…/ldap-proxy:v0.1.0` | Federation gateway image ([`SambaFederation` `spec.gateway`](/reference/federation/)). |
| `image.updateServer` | `…/update-server:v0.1.0` | Windows update server image (MS-WUSP, [`UpdateServer`](/reference/updateserver/)). |
| `image.updateMirror` | `…/update-mirror:v0.1.0` | Upstream mirror image (MS-WSUSSS, Internet zone, [`UpdateMirror`](/reference/updatemirror/)). |
| `image.pullPolicy` | `IfNotPresent` | Pull policy. |
| `watchNamespaces` | `[]` **(required)** | Namespaces managed by the operator. It has **no cluster-wide rights**; the chart creates in each one a RoleBinding to its ClusterRole. The chart refuses an empty list. |
| `createNamespaces` | `[]` | Subset of `watchNamespaces` that the chart creates itself. |
| `directoryResync` | `60s` | Reconvergence period for directory objects (`Managed` domains). |
| `clusterDNS` | `""` | DNS relayed by default by the DCs (empty = the operator pod's first nameserver). |
| `replicaCount` | `1` | Operator replicas (only one active, leader election). |
| `resources` | 10m/64Mi … 500m/256Mi | Operator container resources. |
| `affinity`, `nodeSelector`, `tolerations` | `{}` / `{}` / `[]` | Operator pod placement. |
| `leaderElection` | `true` | Leader election. |
| `podDefaults.<type>` | dc/fileServer/ces/radius with `requests == limits` | Resource and scheduling defaults **per managed pod type**. |

### Resources and QoS of managed pods (`podDefaults`)

The operator applies **per-type defaults** (`dc`, `fileServer`, `ces`, `radius`, `gmsa`,
`federation`, `rodc`) **under** the `spec` of each CR: a `SambaDomain.spec` / `SambaFileServer.spec`
always overrides. Precedence: **CR field > type Helm default > unset**. The chart renders these
values into a ConfigMap mounted in the operator.

- The defaults deliver `requests == limits`: managed pods are in **Guaranteed** QoS, all containers included (init and the `chrony` sidecar).
- A CR that sets its own `resources` **replaces** the default wholesale, with no per-name merge — so a limit never falls below its request. The resulting QoS then depends on the CR's values.
- `runtimeClassName` (for **Kata**) and `priorityClassName` are set the same way, per type (Helm) or per CR (`spec.scheduling.runtimeClassName`, `spec.scheduling.priorityClassName`).
- `podDefaults: {}` disables all defaults: the pods fall back to **BestEffort**, except what the CRs define.

## What the chart installs

- The **21 CRDs** (`crds/`): `SambaDomain`, `SambaDomainRO`, `SambaOrganizationalUnit`, `SambaUser`, `SambaGroup`, `SambaDNSRecord`, `SambaFileServer`, `SambaDomainBackup`, `SambaDomainRestore`, `SambaGroupPolicy`, `SambaTrustedCA`, `SambaCertEnrollment`, `SambaCertRevocation`, `SambaPasswordPolicy`, `SambaRadius`, `SambaGMSA`, `SambaServiceAccount`, `SambaFederation`, and the Windows updates trio `UpdateMirror`/`UpdateServer`/`UpdateApproval`.
- A **ClusterRole** for the operator, bound **only by RoleBinding** in each `watchNamespaces` (never a ClusterRoleBinding).
- The **ClusterRole `cnds-dc-directory-role`**: the operator does not hold it, it can only bind it (restricted `bind` verb) to the service account of a `Managed` DC.
- The **ServiceAccount**, the **leader-election Role/RoleBinding** (operator namespace), and the **Deployment**.

The CRDs in the `crds/` folder are not deleted by `helm uninstall` (Helm behavior): they are additive.

The operator only sees and acts within the namespaces of `watchNamespaces`. To add one, include it in the value and reapply the chart. See the [security model](/security/).

## Storage

No RWX volume: Samba's databases rely on `fcntl`/`mmap` locks, discouraged on a network file system. All volumes are **block `ReadWriteOnce`**.

| Volume | Class | Size | Policy |
| --- | --- | --- | --- |
| DC (`SambaDomain`) | `spec.storage.storageClassName` (cluster default) | `spec.storage.size` (2Gi) | `spec.storage.reclaimPolicy` (`Retain`) |
| Share (`SambaFileServer`) | `shares[].storage.storageClassName` (cluster default) | `shares[].storage.size` (2Gi) | kept when the server is deleted |
| File server state | cluster default | 1Gi | deleted with the server |
| Archive (`SambaDomainBackup`) | `spec.storage.storageClassName` (cluster default) | `spec.storage.size` (2Gi) | per the owner |

When no class is specified, the DC volume, the share volumes, the file server state volume and the backup archive are provisioned on the cluster's default StorageClass.

## Uninstallation (order to follow)

CNDS resources carry **finalizers** that only the operator (or a DC's agent) knows how to remove, after cleaning up the corresponding AD object. **You must therefore delete the CRs before removing the operator**, otherwise namespace deletion stalls (the finalizer can no longer be removed).

Clean order, with the operator still in place:

```bash
# 1. Delete the samba resources (SambaDomains last: they demote/remove their DCs)
kubectl -n <ns> delete \
  sambafederations,sambaserviceaccounts,sambacertenrollments,sambaradiuses,sambagmsas,\
  sambafileservers,sambadomainrestores,sambadomainbackups,sambagrouppolicies,sambatrustedcas,\
  sambausers,sambagroups,sambaorganizationalunits,sambadnsrecords --all --wait
kubectl -n <ns> delete sambadomains --all --wait   # wait for the DC teardown to finish

# 2. Only then remove the operator
helm uninstall cnds -n cnds-system
```

The [lifecycle & upgrades](/lifecycle/#teardown) page details the full teardown and its safeguard, which refuses to remove the operator as long as a domain would be destroyed silently.

### Unblock a stuck namespace (recovery)

If a namespace stays in `Terminating` because a samba CR keeps a finalizer while the operator/DCs are gone (e.g. `helm uninstall` run too early), remove the CNDS finalizers **with your cluster-admin credentials**, object by object:

```bash
kubectl -n <ns> patch <kind>/<name> --type=merge -p '{"metadata":{"finalizers":[]}}'
```

For a single pass over all watched namespaces — **while the operator's RBAC is still installed** — run the `/manager strip-finalizers` subcommand from the operator image under its ServiceAccount (`cnds-controller-manager`, already allowed to patch `cnds.dev` resources in the watched namespaces):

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

If `helm uninstall` has already removed the ServiceAccount and its RoleBindings, this form no longer has the rights — use the object-by-object form above.

This removal does not delete the AD object (there is no longer an agent to do it) — but at uninstall the DCs and their volumes leave anyway, so the directory is destroyed in full: nothing is orphaned.
