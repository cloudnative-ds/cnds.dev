---
title: "SambaFileServer"
---

`SambaFileServer` (`cnds.dev/v1alpha1`, short name `sfs`) deploys an SMB file server that is a **member** of a domain: it hosts no copy of the directory, it asks the DC for Kerberos tickets and group membership, and serves shares whose rights follow AD groups.

## Two domain sources

Exactly one of the two:

- **`domainRef`**: a `SambaDomain` managed by this operator, in the same namespace.
- **`externalDomain`**: a domain managed elsewhere, joined with credentials from a Secret.

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaFileServer
metadata:
  name: files
  namespace: ad
spec:
  domainRef:  # OR externalDomain below
    name: corp
  shares:
    - name: projets
      storage:
        size: 5Gi
      readWriteGroups: [{name: ingenieurs}]
      readOnlyGroups:  [{name: stagiaires}]
```

External domain:

```yaml
spec:
  externalDomain:
    realm: CORP.EXAMPLE.ORG
    netbiosName: CORP
    dcAddresses: [192.168.10.10]    # DNS/DC the member queries
    joinSecretRef:  # keys: username, password (consumed once)
      name: join-creds
```

## Fields

| Field | Description |
| --- | --- |
| `domainRef` / `externalDomain` | Domain source (exactly one; admission rule). |
| `shares[].name` | Name of the share and of its directory. |
| `hibernation` | `true` deletes the file server pod and **keeps the share PVCs**; dropping the field recreates the pod on its volumes. See [Hibernation](/en/lifecycle/#hibernation). |
| `shares[].storage` | Share volume (`ReadWriteOnce`). Kept when the server is deleted. |
| `shares[].storage.size` | Size of the share volume (default **2Gi**). |
| `shares[].storage.storageClassName` | Storage class of the share volume (default: the cluster's default class). |
| `shares[].readWriteGroups` | AD groups with read-write access. |
| `shares[].readOnlyGroups` | AD groups with read-only access. |
| `replicas` | Number of file server pods (default `1`). Single-replica in v0.1. |
| `security.profile` / `security.overrides` | `Hardened` (default) or `Compatible`, + `smb.conf` overrides. Parameters that **run commands** (`root preexec`, `panic action`…) and the reserved share names (`global`, `homes`) are **refused**; an override that weakens a hardened parameter raises `SecurityProfileWeakened`. |
| `network.dcAddressing` | `LoadBalancer` (default) or `ClusterIP`: type of the server's Service, whose address is registered in the AD zone. |
| `network.dcService` / `dcServiceOverrides[]` | `annotations`, `labels`, `loadBalancerClass` of the Service (e.g. to pin the IP via `lbipam.cilium.io/ips`). See [Domain DNS](/en/dns/#pin-the-dc-ip). |
| `scheduling`, `resources`, `image` | As for `SambaDomain`. |

## How it works

- The server joins the domain over Kerberos (the hardened profile blocks NTLM). For a **Managed** domain, the join uses a least-privilege delegated account (`cnds-joiner`) rather than Administrator: the machine account lands in a dedicated `machines` OU, then the DC agent neutralizes the join account (owner switched to Domain Admins, joiner's rights removed). For a **Detached** domain — or via the fallback annotation `cnds.dev/join-with-admin` — the join uses Administrator, signaled by an `AdministratorJoin` Event.
- The machine account persists on a state volume; the password is not re-read. If it **loses its state** (PVC deleted) or if the CR is recreated under the same name, the operator re-enables the bootstrap and the agent cleans up the residual account so that the server **rejoins** cleanly.
- It is reachable through a **Service**; its AD name (`<name>.<realm>`) is registered on the Service's address. Clients authenticate over Kerberos.
- Each share's rights are set as NT ACLs (`user.NTACL`) from the declared groups: a member of `readWriteGroups` writes, a member of `readOnlyGroups` reads only, others are denied.
- Unprivileged (7 capabilities), like the DC.

## Status

| Condition | Meaning |
| --- | --- |
| `Ready` | The server is serving its shares. |
| `Joined` | The server is a member of the domain. |
| `SecurityProfileWeakened` | An override weakens a parameter of the `Hardened` profile. The comparison normalizes Samba synonyms (e.g. `min protocol` for `server min protocol`) on the sensitive parameters, so that an alias does not bypass the detection. |

`status.address` gives the Service's address, `status.realm` the joined realm, `status.shares` the served shares.

`status.hostname` (dNSHostName, e.g. `files.corp.example.org`) and `status.netbiosName` (e.g. `FILES`) expose the member's **Active Directory identity**, distinct from the Kubernetes object name (`corp-fs-files-0`) — see [AD naming and identity](/en/naming-identity/).

## Verify

From a domain-joined machine (using the controller as its DNS server), reach the share by its **AD name** (`<name>.<realm>`). Access is **Kerberos** — a `cifs/<name>.<realm>` ticket is issued, never NTLM. A member of a `readWriteGroups` writes, a member of a `readOnlyGroups` reads only:

```powershell
New-Item \\files.corp.example.org\projets\test.txt   # write (readWriteGroups member)
klist                                                 # Server: cifs/files.corp.example.org
```

Deleting a `SambaFileServer` removes the pod, the Service, the configuration and the state volume, but keeps the share volumes: the data survives.
