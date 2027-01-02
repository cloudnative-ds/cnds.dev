---
title: "Security model"
---

A domain controller is a **Tier 0** asset: whoever controls it can read the `krbtgt` key and impersonate any account. CNDS is designed so that the operator itself **holds no domain power**.

## What the operator can and cannot do

| | The operator |
| --- | --- |
| Cluster-wide rights | **None.** It acts only in the namespaces listed in `WATCH_NAMESPACES`, via RoleBinding. |
| Execute a command in a pod (`pods/exec`) | **Never**, including in DC pods. |
| Read a Secret | **Never.** It can create the generated bootstrap Secret and delete those it owns. |
| AD credentials | **None.** It knows neither the Administrator password nor a service account. |
| Channel to a DC | The pod agent's `/status` API: read-only HTTP, no secret (phase, SID, version). |
| Lifecycle | It creates, recreates and deletes pods, Services, volumes and certificates. |

The DC pod agent, shipped in the operator image, bootstraps the domain and starts Samba. It provisions only once, on an empty volume, and only on the operator's instruction.

## What remains Tier 0

As with an AD VM and its hypervisor, these actors have full access to the domain. They must be treated as domain admins:

- the cluster administrators;
- anyone who can create a pod in the DC's namespace, or read its Secrets there;
- root on the nodes where a DC runs, and the storage administration (volumes, snapshots).

Recommendations:

- a **dedicated namespace** per domain, where only the operator and the domain admins have rights;
- **dedicated nodes** (`spec.scheduling`) if your policy requires it;
- the API server's **audit logs** monitored for `pods/exec` and Secret reads in that namespace;
- an **Administrator password to change** after the domain is created, and the bootstrap Secret to delete: it is only used for the first provision.

<a id="managed-vs-detached"></a>

## Writing to the directory: Managed versus Detached

The management mode decides who writes to the directory (see [Management modes](/modes-de-gestion/) for the full matrix). On the security side, the essentials come down to one rule: in `Detached`, no Kubernetes resource writes to the directory; in `Managed`, only the controller pod's agent does, never the operator.

A managed domain can be **detached** (`Managed` → `Detached`), never the reverse: an admission rule refuses `Detached` → `Managed`. It protects against an accidental change, or an account that only has the right to modify the resource. It does not protect against a namespace admin: by deleting the domain then recreating it as `Managed` on a kept volume (`Retain`), they regain management. This is not a flaw, since a namespace admin is Tier 0 anyway — but reserve `update` and `delete` on `sambadomains` for the domain admins.

## Administrator password

The Secret (`adminPasswordSecretRef`, or `<domain>-admin` if generated) **provisions** the domain (first DC pod, the later ones do not mount it) and remains **required** by several operations that authenticate as Administrator:

- the **backup** (`samba-tool domain backup online`) and the **restore**;
- the **join** of members (file servers, RADIUS, gMSA provider) in **Detached** mode, or in Managed via the recovery annotation `cnds.dev/join-with-admin`.

In **Managed** mode, the file server join does not use Administrator but a least-privilege delegated join account.

:::caution[Do not delete this Secret lightly]
As long as you use the **backup**, the **restore** or a **Detached** domain, the Secret must stay present and **up to date**. If you change the Administrator password in the directory (`samba-tool user setpassword`, RSAT), **update the Secret accordingly**: otherwise backup and restore will authenticate with a stale value. The operator never **reads** this Secret and therefore cannot detect the drift.
:::

With `reclaimPolicy: Retain`, also keep this password outside the cluster: it is what grants access to the kept volume.

## Hardening profile (`spec.security.profile`)

A domain ships **`Hardened`** by default. The profile is a fixed set of Samba `[global]` settings
the operator applies to the DC (and, minus the LDAP/NTLM lines, to member servers) — it is the
"hardened profile" the [getting started](/getting-started/) guide points at.

| Setting | Hardened | Effect |
| --- | --- | --- |
| `ntlm auth` | `disabled` | No NTLM (v1/v2) — Kerberos only. |
| `server min protocol` | `SMB3_11` | No SMB1/SMB2; SMB 3.1.1 floor. |
| `server signing` / `server smb encrypt` | `mandatory` / `required` | SMB signing and encryption enforced. |
| `disable netbios` + `smb ports` | `yes` + `445` | No NetBIOS, no port 139. |
| `ldap server require strong auth` | `yes` | LDAP **simple bind allowed over LDAPS**, refused in plaintext. |
| `restrict anonymous` | `2` | No anonymous enumeration. |
| `kerberos encryption types` | `strong` | AES only; RC4/DES refused. |

**What Hardened breaks** — anything that relies on NTLM or legacy SMB:

- services that authenticate over **NTLM** instead of Kerberos: connecting by **IP address or bare
  NetBIOS name** (no SPN → NTLM fallback), legacy apps wired to NTLM, some **network printers /
  MFPs**, and **pre-2008 Windows**;
- **SMB1 / CIFS** clients, and anything that cannot sign and encrypt SMB3;
- **plaintext LDAP** simple binds (port 389 without TLS).

What is **not** broken, contrary to a common worry: **LDAP simple bind over LDAPS is permitted**
(`ldap server require strong auth = yes` only rejects SASL binds without channel binding and
plaintext binds — an app that binds over LDAPS keeps working); Kerberos logon and the
[Windows join](/join-windows/) (present the account in UPN form); and every CNDS-managed service.

Set **`spec.security.profile: Compatible`** to lift these settings when a legacy client leaves you
no choice — it re-enables NTLM, older SMB and NetBIOS. It is a deliberate weakening: the operator
then raises a **`SecurityProfileWeakened`** condition so the trade-off stays visible in `status`.
Prefer fixing the client (FQDN instead of IP, Kerberos, SMB3) over weakening the whole domain.

## Pod Security Admission and OpenShift

CNDS infrastructure pods use **no privileged container**, **no host namespace** (`hostNetwork`, `hostPID`, `hostIPC`) and **no `hostPath` volume**. Samba does, however, need to run as **root** inside its container with a **small, explicit** set of Linux capabilities — `CHOWN`, `DAC_OVERRIDE`, `FOWNER`, `SETUID`, `SETGID`, `NET_BIND_SERVICE`, `KILL` — to manage file ownership and SMB impersonation. Every other capability is dropped (`drop: ALL`), `allowPrivilegeEscalation` is `false`, and the seccomp profile is `RuntimeDefault`.

| Component | User | Added capabilities | Required level |
| --- | --- | --- | --- |
| Operator, and satellites (federation gateway, RADIUS server, update server/mirror, revocation, backup) | non-root | none (`drop: ALL`) | `restricted` |
| Domain controller, file server, **join** containers | root | the 7 above | `privileged` |

### Pod Security Admission (Kubernetes)

Because the DC/file-server/join pods add capabilities beyond `NET_BIND_SERVICE`, they satisfy **neither `baseline` nor `restricted`**: their namespace must be at the **`privileged`** PSA level (meaning "PSA does not restrict this namespace" — **not** a privileged container). The chart sets these labels on the namespaces it creates (`createNamespaces`):

```yaml
podSecurity:
  enforce: privileged   # the minimum that lets the DC start
  warn: baseline        # the API server logs what exceeds it
  audit: baseline
```

The operator's own namespace can stay `restricted`. For a domain namespace you create yourself (outside `createNamespaces`), label it: `kubectl label ns <domain> pod-security.kubernetes.io/enforce=privileged`.

### OpenShift (SecurityContextConstraints)

On OpenShift, the default `restricted-v2` SCC rejects the DC pods (root + capabilities). Enable the integration so the chart installs a dedicated SCC — same capabilities, `RunAsAny`, no privileged container or host namespace — bound to the domain namespaces' ServiceAccounts:

```yaml
openshift:
  enabled: true
```

The DC/file-server/join ServiceAccounts are created per domain at runtime (dynamic names), so the SCC is granted to each `createNamespaces` namespace's **ServiceAccount group** — keep those namespaces dedicated to CNDS workloads.

## Known limitations

### Admin Secret planted before the first provision

When the password is generated (no `adminPasswordSecretRef`), the operator creates `<domain>-admin` with `create`. Because it never reads Secrets, it cannot verify that an already-present `<domain>-admin` Secret is really its own: on `AlreadyExists`, it reuses it. A principal that has `secrets:create` (even without `secrets:get`) in the domain namespace, before the very first provision, can therefore plant an Administrator password it knows.

The countermeasure is at the RBAC level: **reserve `secrets:create` in the domain namespace for the operator and the domain admins**, and monitor Secret creations in the audit logs. In the "dedicated namespace" model, anyone who can create an object in a DC's namespace is already Tier 0 (see [What remains Tier 0](#what-remains-tier-0)).

### Agent status API on `:9100`

Each DC agent serves an unauthenticated HTTP API on `:9100`, which the operator queries. It is **read-only**: a status `GET` returns the phase, the errors, the domain SID and the replication/FSMO state. No command transits through it. A neighboring pod in the domain namespace can therefore read this information — disclosure, no takeover.

For a multi-tenant model where this disclosure is a problem, put the operator and the agents in mTLS with the domain CA. A NetworkPolicy on `:9100` is discouraged on DC pods: as soon as a policy selects a pod, every unlisted port is refused, and you would have to enumerate all the AD ports, including the dynamic RPC range; one omission breaks the domain.
