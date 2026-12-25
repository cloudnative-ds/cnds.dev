---
title: "Management modes"
---

A `SambaDomain` is managed in one of two modes, carried by `spec.management`. The mode answers a single question: does the operator write to the domain's directory, or not.

## Detached

`Detached` (the default) limits the operator to the **controller lifecycle**: pod, PVC, Service, LDAPS certificate, backup, signed NTP. No directory resource is applied, and nothing writes to the AD on Kubernetes's behalf.

This is the mode for taking over a production domain: automation operates the controllers with no write power at all over the directory.

## Managed

`Managed` adds the **directory resources**: users, groups, organizational units, DNS records, GPOs, service keytabs, CA publication, gMSAs, service accounts. A `Managed` domain can then be described entirely in YAML.

These writes go through the controller pod's agent; the operator itself never receives write access to the directory (see [Security model](/en/security/)).

Only the `Managed` → `Detached` transition is allowed.

## External domains

A domain member does not require CNDS to manage that domain. A [`SambaFileServer`](/en/reference/fileserver/) can target an **external domain** (`externalDomain`) — an AD administered entirely elsewhere, Windows or Samba — which it joins with join credentials, without the operator touching it.

The general rule:

- Anything that **writes to the directory** requires `Managed`.
- Anything that is part of the **controller lifecycle** or of a **member** (file server, RADIUS) works in `Managed` as well as `Detached`.
- Only the file server can target an external domain.

## Capability matrix

Legend: ✅ supported · ❌ not supported · ⚠️ partial · N/A not applicable.

| Capability | Managed | Detached | External domain | Operator's role |
|---|:--:|:--:|:--:|---|
| **[SambaDomain](/en/reference/sambadomain/)** (the DC) | ✅ DC + directory agent | ✅ DC only | — | Deploys and supervises the controller pod(s); in Managed, also enables the directory reconcilers. |
| **[SambaUser / SambaGroup / OU](/en/reference/directory/)** | ✅ | ❌ | ❌ | Directory write by the in-DC agent (`directoryctl`). |
| **[SambaComputer](/en/reference/computer/)** (ODJ) | ✅ | ❌ | ❌ | Machine account and Offline Domain Join blob created by the in-DC agent. |
| **[SambaGroupPolicy](/en/reference/grouppolicy/)** (GPO) | ✅ | ❌ | ❌ | Writes the GPO to SYSVOL and the directory via the agent. |
| **[SambaDNSRecord](/en/reference/directory/)** | ✅ | ❌ | ❌ | AD DNS record via the agent. |
| **[SambaTrustedCA](/en/reference/trustedca/)** | ✅ | ❌ | ❌ | Publishes a CA to NTAuth/root via the agent. |
| **[SambaGMSA](/en/reference/gmsa/)** | ✅ | ❌ | ❌ | Managed service account applied by the agent. |
| **[SambaServiceAccount](/en/reference/serviceaccount/)** | ✅ | ❌ | ❌ | Account and keytab created by the agent. |
| **[SambaFederation](/en/reference/federation/)** (IdP bridge) | ✅ | ❌ | ❌ | Relies on a `SambaServiceAccount`, hence on the directory agent. |
| **[AD CS — SambaCertEnrollment](/en/reference/cert-enrollment/)** | ✅ | ❌ | ❌ | `HTTP/<host>` keytab, CA publication and autoenroll GPO, all via the directory agent. No `externalDomain`. |
| **[PKINIT](/en/reference/pkinit/)** (certificate logon) | ✅ | ⚠️ | ❌ | The KDC configuration is applied to any operated controller; but the logon certificates come from AD CS (Managed) and the certificate → account mapping is a directory write (Managed). |
| **[Signed NTP](/en/reference/sambadomain/)** | ✅ | ✅ | N/A | `chrony` sidecar in the controller pod (signed MS-SNTP via `ntp_signd`), independent of the reconcilers. Externally, the external AD serves time. |
| **[SambaDomainBackup](/en/reference/backup/)** | ✅ | ✅ | ❌ | `samba-tool domain backup online` (Kerberos) against the operated controller, in both modes. Requires an operated `domainRef`. |
| **[SambaFileServer](/en/reference/fileserver/)** (SMB) | ✅ | ✅ | ✅ | **Member**: joins the domain, applies NT ACLs locally, resolves groups via winbind. The referenced AD groups must exist — created by the agent in Managed, by the administrator in Detached or external. |
| **[SambaRadius — EAP-TLS](/en/reference/radius/)** | ✅ | ✅ | N/A | No join required (certificates); works even without a domain. |
| **[SambaRadius — TTLS-PAP / PEAP](/en/reference/radius/)** | ✅ | ✅ | ❌ | **Member** join (machine keytab) to an operated `SambaDomain`, Managed or Detached; no `externalDomain`. |

## Choosing a mode

- **Taking over a production AD** — `Detached`. The file server (including toward an external Windows AD), RADIUS, backup and signed NTP remain available. Unavailable: directory objects and AD CS, which require a write to the directory.
- **Describing a domain in GitOps** — `Managed`. Everything is available, the directory is declared end to end.
