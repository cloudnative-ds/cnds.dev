---
title: "Prometheus metrics"
---

The operator exposes **business metrics** (`cnds_` prefix) on controller-runtime's `/metrics` endpoint. All of them are **derived from the status** of the resources, without reading a Secret or querying a DC.

## Enable

Disabled by default. In the chart's `values`:

```yaml
metrics:
  enabled: true              # serves /metrics over HTTP on port 8080 + creates the metrics Service
  serviceMonitor:
    enabled: true            # requires the Prometheus Operator CRDs
    labels:  # to be selected by your Prometheus
      release: kube-prometheus-stack
  prometheusRule:
    enabled: true            # example alerts (see below)
```

Without the Prometheus Operator, leave `serviceMonitor`/`prometheusRule` at `false` and scrape the `*-metrics` Service (port 8080) yourself.

## Exposed metrics

| Metric | Type | Labels | Meaning |
| --- | --- | --- | --- |
| `cnds_domain_ready` | gauge | `namespace`, `domain` | 1 if the domain's `Ready` condition is true. |
| `cnds_domain_health_code` | gauge | `namespace`, `domain` | Health: `0` OK, `1` Degraded, `2` Critical, `3` Unknown. |
| `cnds_domain_dc_total` | gauge | `namespace`, `domain` | Number of DCs tracked for the domain. |
| `cnds_domain_dc_ready` | gauge | `namespace`, `domain` | Number of DCs currently `Ready`. |
| `cnds_domain_functional_level_info` | gauge (=1) | `namespace`, `domain`, `level` | Current AD functional level, carried as a label. |
| `cnds_domain_fsmo_role` | gauge (=1) | `namespace`, `domain`, `role`, `holder` | Which DC (`holder`) holds each FSMO role. |
| `cnds_dc_ready` | gauge | `namespace`, `domain`, `dc` | 1 if this DC serves clients. |
| `cnds_dc_reachable` | gauge | `namespace`, `domain`, `dc` | 1 if the operator reached the DC's agent and Samba is running. |
| `cnds_backup_last_success_timestamp_seconds` | gauge | `namespace`, `domain` | Unix time of the last successful `SambaDomainBackup`. |
| `cnds_domain_security_profile_info` | gauge (=1) | `namespace`, `domain`, `profile` | smb.conf security profile: `Hardened` or `Compatible`. |
| `cnds_domain_security_weakened` | gauge | `namespace`, `domain` | 1 if `overrides` weaken the Hardened profile (`SecurityProfileWeakened` condition). |
| `cnds_domain_management_info` | gauge (=1) | `namespace`, `domain`, `mode` | Management mode: `Managed` or `Detached`. |
| `cnds_component_ready` | gauge | `namespace`, `component`, `name` | 1 if the component's `Ready` condition is true. `component` ∈ `fileserver`, `radius`, `federation`, `certenrollment`. |

The per-DC / per-role series are **cleaned up** when a DC leaves the set or a role moves, and **all** of a domain's series are removed when it is deleted (no phantom metric).

## Per-pod metrics (direct scrape of the agent)

The metrics above are **aggregated** and derived from the status by the operator (kube-state-metrics style).
For the **runtime health of a given pod**, the in-pod agent additionally exposes a Prometheus `/metrics` on its
port (`9100`), **scraped directly on each pod** — the `pod`/`namespace`/`node` labels are added by
the scrape. To enable: `metrics.agentPodMonitor.enabled=true` (creates a `PodMonitor` selecting the pods
`app.kubernetes.io/managed-by=cnds` in the `watchNamespaces`; requires the Prometheus Operator).

The metric set is **role-aware**: a **DC** (or RODC) exposes `cnds_dc_*`, a **file
server** (member) exposes `cnds_fileserver_*` — the DC signals (DNS, replication, FSMO) make no sense
on a member and are therefore not emitted. The enrollment / federation pods do not expose this port and are not
scraped by this `PodMonitor` (see their own sections).

**On a DC:**

| Metric | Type | Description |
| --- | --- | --- |
| `cnds_dc_up` | gauge (=1) | The DC's agent responds (absence of the series = DC down). |
| `cnds_dc_dns_healthy` | gauge | 1 if this DC's AD DNS responds correctly. |
| `cnds_dc_replication_healthy` | gauge | 1 if this DC's DRS replication is failure-free. |
| `cnds_dc_join_infra_ready` | gauge | 1 if the join infrastructure is present (PDC holder). |
| `cnds_dc_directory_syncs_total` | counter | Directory reconciliation passes of the in-pod agent. |
| `cnds_dc_fsmo_role` | gauge (=1) | One series per held FSMO role (`role`). |

**On a file server (`SambaFileServer`):**

| Metric | Type | Description |
| --- | --- | --- |
| `cnds_fileserver_up` | gauge (=1) | The member's agent responds (absence of the series = pod down). |
| `cnds_fileserver_joined` | gauge | 1 if the member is joined to the domain and serving SMB. |
| `cnds_fileserver_shares` | gauge | Number of SMB shares served by this member. |
| `cnds_fileserver_directory_syncs_total` | counter | Config/shares convergence passes of the agent. |

These metrics reuse the status that the agent already publishes.

## Enrollment metrics (`ces-server`)

The enrollment service (CEP/CES, CRD `SambaCertEnrollment`) exposes its counters on a **dedicated plain-HTTP
port** (`ces-metrics`, `9100`), distinct from the TLS port `8443` of the CEP/CES requests. Prometheus scrapes it without
Kerberos or a client certificate. The same `agentPodMonitor` covers it (endpoint `ces-metrics`) — nothing more to
enable. The enrollment counters are incremented **after authentication**, so they reflect real
enrollment results, not the `401 Negotiate` steps of the SPNEGO handshake.

| Metric | Type | Description |
| --- | --- | --- |
| `cnds_ces_up` | gauge (=1) | The ces-server responds (absence of the series = down). |
| `cnds_ces_cep_requests_total` | counter | CEP policy requests served (post-auth). |
| `cnds_ces_enroll_requests_total` | counter | CES enrollment requests received (post-auth). |
| `cnds_ces_enroll_success_total` | counter | Enrollments that returned a certificate (HTTP 2xx). |
| `cnds_ces_enroll_failure_total` | counter | Failed enrollments (non-2xx). |

An enrollment failure rate reads `rate(cnds_ces_enroll_failure_total[5m])`.

## Example alerts

`prometheusRule.enabled: true` installs the following example alerts:

| Alert | Expression | For |
| --- | --- | --- |
| `SambaDomainNotReady` | `cnds_domain_ready == 0` | 15 min |
| `SambaDomainCritical` | `cnds_domain_health_code >= 2` | 5 min |
| `SambaDomainControllerDown` | `cnds_domain_dc_ready < cnds_domain_dc_total` | 15 min |
| `SambaBackupTooOld` | `time() - cnds_backup_last_success_timestamp_seconds > 36*3600` | 1 h |
| `SambaSecurityWeakened` | `cnds_domain_security_weakened == 1` | 1 h |
| `SambaCertExpiringSoon` | `(cnds_dc_cert_expiry_timestamp_seconds or cnds_ces_cert_expiry_timestamp_seconds) - time() < 14*86400` | 1 h |

## Certificate expiry

Expiry is exposed **by the component that holds the certificate**. Each metric is a **Unix expiry
timestamp** (absolute value, which does not drift between two scrapes); the days remaining are computed on the
PromQL side: `(<metric> - time()) / 86400`.

| Metric | Labels | Source | Meaning |
| --- | --- | --- | --- |
| `cnds_dc_cert_expiry_timestamp_seconds` | `cert="kdc"` | DC agent | Expiry of the KDC PKINIT certificate (smartcard/PKINIT logon breaks if it expires). |
| `cnds_ces_cert_expiry_timestamp_seconds` | `cert="tls"` | ces-server | Expiry of the enrollment service's TLS certificate. |

Not yet exposed: the DC's LDAPS certificate (Samba manages it internally) and the CAs (NTAuth, enrollment CA)
— tracked in the meantime by the `Ready` condition of the cert-manager `Certificate` objects and the `KDCCertificate`
field of the `SambaDomain`. The `SambaCertExpiringSoon` alert above fires under 14 days.
