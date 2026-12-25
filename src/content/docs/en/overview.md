---
title: "CNDS"
---

**CNDS** — *Cloud Native Directory Services* — runs an Active-Directory-compatible enterprise directory on Kubernetes. The domain, its controllers, its users and the whole ecosystem around them (file servers, GPOs, PKI, RADIUS, federation) are described as Kubernetes resources. Your Windows and Linux workstations join it and authenticate against it just as they would with a Microsoft AD.

Built on Samba. Hardened by default: LDAPS, PKINIT, NTLM disabled.

:::note[Read before use]
CNDS interoperates with Microsoft products and protocols. **Trademarks**, **Microsoft licensing responsibility** and the **protocol basis** (public specifications, no reverse engineering) are detailed in the [IP & licenses](/en/legal/).
:::

## Features

- Domains with one or several controllers, with DC addition and version upgrades — Samba, functional level — without downtime or reprovisioning.
- Declarative management of the directory: users, groups, organizational units, DNS records and password policies.
- SMB file servers, GPOs, PKI (AD CS), 802.1X RADIUS and identity federation, each described by a dedicated resource.
- Migration of an existing Windows AD: joining the forest, replication and FSMO role transfer.
- Administration with `kubectl`, in YAML or from the [web console](/en/console-web/).

## Capabilities

| Domain | Resource(s) | For what |
| --- | --- | --- |
| **Domain & DC** | [`SambaDomain`](/en/reference/sambadomain/) | The domain, its controllers, the functional level, the security profile, restoration. |
| **Migration** | [`SambaDomain.joinExisting`](/en/migration/) | Take over a Windows AD: join the forest as a writable controller, then transfer the FSMO roles. |
| **Edge (RODC)** | [`SambaDomainRO`](/en/reference/rodc/) | Read-only replica of a remote domain — branch office, DMZ, edge. |
| **Directory** | [`SambaUser` · `SambaGroup` · `SambaOrganizationalUnit` · `SambaDNSRecord` · `SambaPasswordPolicy`](/en/reference/directory/) | Users, groups, OUs, DNS records and fine-grained password policies, in YAML. |
| **Machines (ODJ)** | [`SambaComputer`](/en/reference/computer/) | Machine account and Offline Domain Join blob: join a VM or workstation offline (air-gap, golden image, fleet). |
| **Files** | [`SambaFileServer`](/en/reference/fileserver/) | Domain-member SMB shares, permissions by AD group. |
| **Backup / restore** | [`SambaDomainBackup` · `SambaDomainRestore`](/en/reference/backup/) | Backup to PVC or S3, and orchestrated restoration of the domain. |
| **Policies** | [`SambaGroupPolicy`](/en/reference/grouppolicy/) | Registry GPOs and their links. |
| **PKI / AD CS** | [`SambaCertEnrollment`](/en/reference/cert-enrollment/) · [`SambaTrustedCA`](/en/reference/trustedca/) · [PKINIT](/en/reference/pkinit/) | Certificate enrollment, CA publication, certificate logon. |
| **802.1X network** | [`SambaRadius`](/en/reference/radius/) | FreeRADIUS EAP-TLS and EAP-TTLS-PAP. |
| **Service accounts** | [`SambaGMSA`](/en/reference/gmsa/) · [`SambaServiceAccount`](/en/reference/serviceaccount/) | gMSAs with rotating passwords, read-only bind accounts. |
| **Windows updates** | [`UpdateMirror` · `UpdateServer` · `UpdateApproval`](/en/windows-updates/) | Mirror of Microsoft updates, WSUS-compatible server, approval by workstation ring. |
| **Identity federation** | [`SambaFederation`](/en/reference/federation/) | Bridge to an identity provider such as Keycloak. |
| **Web console** | [Headlamp plugin](/en/console-web/) | Graphical administration of all these resources. |
| **Observability** | [Prometheus metrics](/en/observability-metrics/) · [Windows logs → SIEM](/en/observability-siem/) | Health of the domain, the DCs, the FSMO roles and the backups; collection of workstation events. |

## Where to start

1. [**Quick start**](/en/getting-started/) — provision a first domain.
2. [**Installation (Helm)**](/en/install/) — deploy the operator and its CRDs.
3. [**Management modes**](/en/modes-de-gestion/) — `Managed` and `Detached`.
4. [**Security model**](/en/security/) — the operator's powers, the hardened profile, the admin password.
5. [**Lifecycle & upgrades**](/en/lifecycle/) — Samba version, functional level, multi-DC, teardown.

## Prerequisites

- Kubernetes ≥ 1.30.
- **cert-manager**, with an `Issuer` or `ClusterIssuer` for the LDAPS certificates.
- A **LoadBalancer** (Cilium, MetalLB, kube-vip…) and its address pool — or `dcAddressing: ClusterIP` for a cluster-internal domain.
- A **block `ReadWriteOnce` StorageClass**. Samba's databases do not run on a network file system.
