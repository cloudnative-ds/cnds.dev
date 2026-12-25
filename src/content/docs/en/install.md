---
title: "Installation (Helm chart)"
---

The operator is installed with the `charts/cnds` chart.

```bash
helm upgrade --install cnds charts/cnds \
  -n cnds-system --create-namespace \
  --set image.operator=ghcr.io/cloudnative-ds/cnds/operator@sha256:… \
  --set image.dc=ghcr.io/cloudnative-ds/cnds/dc@sha256:… \
  --set image.fileServer=ghcr.io/cloudnative-ds/cnds/fileserver@sha256:… \
  --set image.radius=ghcr.io/cloudnative-ds/cnds/radius@sha256:… \
  --set image.ldapProxy=ghcr.io/cloudnative-ds/cnds/ldap-proxy@sha256:… \
  --set watchNamespaces='{ad}' --set createNamespaces='{ad}'
```

## Values

| Value | Default | Description |
| --- | --- | --- |
| `image.operator` | — | Operator image. It **also carries the agent** injected into every DC and file server pod. Pin by digest. |
| `image.dc` | — | Domain controller image (Samba DC). By digest. |
| `image.fileServer` | — | File server image (Samba member). By digest. |
| `image.radius` | — | RADIUS server image ([`SambaRadius`](/en/reference/radius/)). By digest. |
| `image.ldapProxy` | — | Federation gateway image ([`SambaFederation` `spec.gateway`](/en/reference/federation/)). By digest. |
| `image.updateServer` | — | Windows update server image (MS-WUSP, [`UpdateServer`](/en/reference/updateserver/)). By digest. |
| `image.updateMirror` | — | Upstream mirror image (MS-WSUSSS, Internet zone, [`UpdateMirror`](/en/reference/updatemirror/)). By digest. |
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

The operator only sees and acts within the namespaces of `watchNamespaces`. To add one, include it in the value and reapply the chart. See the [security model](/en/security/).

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

The [lifecycle & upgrades](/en/lifecycle/#teardown) page details the full teardown and its safeguard, which refuses to remove the operator as long as a domain would be destroyed silently.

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
