---
title: "SambaDomain"
---

`SambaDomain` (`cnds.dev/v1alpha1`, short name `sd`) describes an Active Directory domain and its domain controllers (DCs). One or more DCs are declared through `spec.dcs[]`.

Lifecycle operations — upgrading the Samba image, raising the functional level, adding or removing a DC, changing the security profile, teardown — are described in [Lifecycle & upgrades](/en/lifecycle/).

## Example

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaDomain
metadata:
  name: corp
  namespace: ad
spec:
  realm: CORP.EXAMPLE.ORG
  netbiosName: CORP
  tls:
    issuerRef:
      kind: ClusterIssuer
      name: my-ca
  storage:
    storageClassName: fast-block
    size: 2Gi
    reclaimPolicy: Retain
  network:
    dcAddressing: LoadBalancer
    dcServiceOverrides:
      - ordinal: 0
        annotations:
          lbipam.cilium.io/ips: 192.168.0.210
```

## `spec` fields

| Field | Default | Description |
| --- | --- | --- |
| `realm` | required | Realm in uppercase (`CORP.EXAMPLE.ORG`). The AD DNS zone is the realm in lowercase. **Immutable.** |
| `netbiosName` | required | Domain NetBIOS name, 15 characters at most, uppercase. **Immutable.** |
| `management` | `Detached` | `Detached`: the operator only manages the DC lifecycle and never writes to the directory. `Managed`: users, groups, OUs and DNS records are declared as Kubernetes resources. Transition is possible **only** from `Managed` to `Detached`. See [Security model](/en/security/#managed-vs-detached). |
| `hibernation` | `false` | **All-or-nothing**: `true` hibernates the whole domain — the operator deletes the pods of **all** DCs and keeps their PVCs, Services and certificates; the domain goes `Ready=False`/`Hibernated`. Dropping the field wakes the DCs from their volumes, with no reprovision or rejoin. Does not cascade to member components. See [Hibernation](/en/lifecycle/#hibernation). |
| `dcs[]` | one DC named `dc` | DC sets (`DCSet`). Each entry: `name` (DNS label, ≤13 chars), `count` (default 1), `roles[]` (FSMO pinning, `count==1` sets only), `readOnly` (makes the set a **RODC within this domain** — distinct from the [`SambaDomainRO`](/en/reference/rodc/) resource, an *edge* RODC of an external domain), `placement`, `resources`, `storage` of the set. Empty = a single DC named `dc`. **7 DCs maximum** across all sets. See [Multiple DCs](#multiple-dcs-multi-dc) and [Lifecycle](/en/lifecycle/#add-domain-controllers-scale-up). |
| `restore` | — | Restores the domain from a backup at provision time (`backupRef`, `fromPVC` or `fromS3`). See [SambaDomainBackup](/en/reference/backup/). |
| `joinExisting` | — | *Lift-and-shift* takeover of an existing Windows AD: instead of provisioning a new domain, the DCs **join** the Windows forest and then take over its roles (FSMO). See [Migration](/en/migration/). |
| `pkinit.enabled` | `false` | Enables certificate login (PKINIT). See [Certificate login](/en/reference/pkinit/). |
| `image` | operator default image | DC image, referenced by digest. It only needs to provide Samba (`samba-dc`, `ldb-tools`): the agent is injected. |
| `storage.storageClassName` | default class | `ReadWriteOnce` block class. No RWX: Samba's databases do not support it. |
| `storage.size` | `2Gi` | Volume size of each DC. |
| `storage.reclaimPolicy` | `Retain` | `Retain` keeps the volume and the generated administrator Secret on deletion; `Delete` removes them. |
| `storage.annotations` | — | Annotations set on each DC's PVC (e.g. to select a storage pool at the provisioner). |
| `adminPasswordSecretRef` | generated | `{name, key}` of the Administrator password, used **only once** at provision time. Absent: the operator creates `<name>-admin` (key `password`) without being able to read it back. See [Security model](/en/security/). |
| `tls.issuerRef` | required | `{name, kind: Issuer\|ClusterIssuer, group}` of the cert-manager issuer for the LDAPS certificates. |
| `dns.forwarders` | cluster DNS | Servers that receive queries outside the AD zone. |
| `dns.backend` | `internal` | The DC's DNS server: `internal` (Samba's built-in DNS) or `bind9` (BIND9 with the Samba DLZ module). `internal` has only a **global** forwarder; `bind9` adds **per-zone conditional forwarding** (`dns.conditionalForwarders`), required to resolve another AD forest (a trusted domain's `_msdcs` records) **without a forwarding loop**. Switching to `bind9` runs `samba_upgradedns --dns-backend=BIND9_DLZ` and serves the AD zone from `named`; the DC image must carry `named` and the DLZ module (`samba-dc:bind9dlz` or newer). |
| `dns.conditionalForwarders[]` | — | `{zone, servers[]}`: each entry resolves a specific zone (the trusted forest and its DCs) through its own servers, leaving every other query to the global forwarder — so **no loop**. Requires `dns.backend: bind9`. Required by a [`SambaTrust`](/en/reference/trust/). |
| `network.dcAddressing` | `LoadBalancer` | `LoadBalancer` or `ClusterIP`. The DC registers its Service address in the AD zone. |
| `network.dcService` | — | `annotations`, `labels`, `loadBalancerClass` applied to each DC's Service. See [Domain DNS](/en/dns/#pin-the-dc-ip). |
| `network.dcServiceOverrides[]` | — | `{ordinal, annotations, labels}` for a specific DC's Service, for example to pin its IP. |
| `functionalLevel` | samba-tool default (2008_R2) | AD functional level of the domain: `2008_R2`, `2012`, `2012_R2` or `2016`. At creation, the operator provisions at the nearest level that `samba-tool domain provision` accepts (2008_R2 or 2016) and then, if the target is higher, **raises** the live domain (schemaupgrade + functionalprep + level raise on the schema master) once **all DCs** announce the target. **Can only be raised**: AD cannot lower a level, and a lower value is rejected. The raise is **irreversible** and pauses destructive actions (eviction, scale-down) during the rollout (condition `RaisingFunctionalLevel`). `status.functionalLevel` gives the current level. |
| `security.profile` | `Hardened` | `Hardened` or `Compatible`. See below. |
| `security.overrides` | — | Explicit `smb.conf` `[global]` settings, applied on top of the profile. |
| `security.kerberos` | Samba defaults | **Kerberos ticket lifetime** policy of the KDC (the "ticket" side of the default domain policy, next to `passwordPolicy`). Fields in **hours**: `ticketLifetimeHours` (TGT, Samba default 10 h), `serviceTicketLifetimeHours`, `renewalLifetimeHours` (default 24 h). An absent/0 field keeps Samba's default. Written to `smb.conf` (`kdc:user/service ticket lifetime`, `kdc:renewal lifetime`). *Note: a GPO Kerberos Policy on the domain would override these — the operator sets none.* |
| `scheduling` | — | `nodeSelector`, `affinity`, `tolerations`, `priorityClassName` and **`runtimeClassName`** of the DC pod. `runtimeClassName` selects the container runtime — e.g. a **Kata** RuntimeClass for VM-level isolation of the DC. A per-pod-type default is also settable operator-wide via `podDefaults.<type>.runtimeClassName` ([install](/en/install/)); the CR value wins. |
| `resources` | — | Requests and limits of the DC container. |

### Security profile

`Hardened` enforces:

| Effect | Setting |
| --- | --- |
| SMB 3.1.1 minimum | `server min protocol = SMB3_11` |
| Mandatory SMB signing | `server signing = mandatory` |
| Mandatory SMB encryption | `server smb encrypt = required` |
| NTLM refused, Kerberos only | `ntlm auth = disabled` |
| Cleartext simple LDAP bind refused | `ldap server require strong auth = yes` |
| No anonymous enumeration | `restrict anonymous = 2` |
| No NetBIOS | `disable netbios = yes`, `smb ports = 445` |
| Strong Kerberos ciphers only | `kerberos encryption types = strong` |

`Compatible` keeps Samba's defaults.

:::caution[LDAP applications under Hardened]
`ntlm auth = disabled` also refuses **simple LDAP binds, even over LDAPS**: Samba checks their password through NTLM. An application that authenticates with a simple bind (DN + password) must:

- switch to Kerberos (SASL GSSAPI) over LDAPS with TLS channel binding, for example `LDAPSASL_CBINDING=tls-endpoint ldapsearch -O maxssf=0 -Y GSSAPI -H ldaps://…`;
- or declare `security.overrides: {ntlm auth: ntlmv2-only}`. The domain then raises `SecurityProfileWeakened`.

Over LDAPS, Samba also refuses a SASL signing layer on top of TLS (`Sign or Seal are not allowed if TLS is used`): use `maxssf=0`.
:::

An override that contradicts `Hardened` is applied, but it raises the `SecurityProfileWeakened` condition with the name of the setting and emits a `Warning` Event. These settings are managed by the operator and cannot be overridden: `realm`, `workgroup`, `netbios name`, `server role`, `acl_xattr:security_acl_name`, `rpc server port:drsuapi`, `rpc server dynamic port range`, `dns update command`, `dns forwarder`, `tls *`, `idmap_ldb:use rfc2307`. Overriding them yields `Ready=False`, reason `InvalidConfiguration`.

## Multiple DCs (multi-DC)

`spec.dcs[]` declares one or more **DC sets**. When omitted, the domain has a single DC named `dc` (pods `corp-dc-0`). For multiple DCs:

```yaml
spec:
  realm: CORP.EXAMPLE.ORG
  netbiosName: CORP
  tls:
    issuerRef:
      kind: ClusterIssuer
      name: my-ca
  dcs:
    - name: dc                 # set "dc": 2 DCs → corp-dc-0, corp-dc-1
      count: 2
      storage:
        storageClassName: fast-block
        size: 4Gi
      placement:               # optional; otherwise soft anti-affinity by default
        topologySpreadConstraints:
          - maxSkew: 1
            topologyKey: kubernetes.io/hostname
            whenUnsatisfiable: ScheduleAnyway
            labelSelector:
              matchLabels:
                cnds.dev/dc-set: dc
    - name: edge                # set "edge": 1 DC → corp-edge-0
      count: 1
      roles: [pdc, rid]         # pins these FSMO roles on corp-edge-0
```

- `count` DCs per set; **7 maximum** across all sets. Each set has its own `placement`, `resources`, `storage`.

DCs are distributed through Kubernetes placement (`scheduling` and `dcs[].placement`: `nodeSelector`, `affinity`, `tolerations`, `topologySpreadConstraints`). **AD sites** (*Sites and Services*) are declared with [`SambaSite`](/en/reference/site/) (sites + subnets); `dcs[].site` places a set's DCs in a named site, for site-aware DC-Locator. Without `site`, DCs live in the default site `Default-First-Site-Name` — where the **first** (provisioned) DC always stays.
- `roles[]` **pins** FSMO roles (`schema`, `naming`, `pdc`, `rid`, `infrastructure`, `domaindns`, `forestdns`) on the set's local-0 DC — only if `count==1`. When not pinned, roles are distributed deterministically. FSMO pinning only operates in **Managed** mode.
- Join, the replication barrier, scale-up/down and FSMO transfer are detailed in [Lifecycle & upgrades](/en/lifecycle/#add-domain-controllers-scale-up).

:::note[Multi-DC join latency]
Adding a DC replicates the database over **DRS/RPC** and can take a while (depending on volume). The agent pins the join's `kinit` to **TCP** against the source DC — UDP to a LoadBalancer Service is an in-cluster black hole. The network must allow **pod → DC Service** traffic on every Samba port, **including RPC** (135 + the pinned `drsuapi`/dynamic range); on a cloud that filters by source IP (e.g. AWS source/dest check), allow the pod CIDR to reach the Service. A slow or failed join is **retried** automatically.
:::

The following configurations are refused (`Ready=False`): duplicate set names, a role pinned on a `count>1` set, a role pinned twice, an unknown role, or a total greater than 7 DCs.

## Functional level

`spec.functionalLevel` sets the AD functional level of the domain (`2008_R2`, `2012`, `2012_R2`, `2016`). It serves both the **creation** and the **raising** of an existing domain.

### At creation

The operator provisions at the nearest level that `samba-tool domain provision` accepts — **2008_R2** or **2016** — and then, if the target is 2012/2012_R2, **raises** the domain up to it. In every case you get a domain at the requested level, with no manual steps.

### Raising an existing domain

Simply increase `spec.functionalLevel`:

```bash
kubectl patch sambadomain corp --type=merge -p '{"spec":{"functionalLevel":"2016"}}'
```

The operator then orchestrates:

1. **Rollout of all DCs** — each DC's `smb.conf` is re-rendered with `ad dc functional level = <target>`; the DC pods restart **one by one** (the next is touched only once the previous is `Ready`) to announce the target.
2. **Barrier** — the schema master raises the domain only when **all** DCs announce at least the target (read from the directory via `Lowest function level of a DC`). A DC not yet rolled blocks the raise, not the other way around.
3. **Raise** — on the schema master: `samba-tool domain schemaupgrade` + `functionalprep` + `domain level raise` (all three are idempotent).

:::caution[Irreversible]
AD **cannot lower** a functional level. The raise is **permanent**: once at 2016, you cannot go back down. Requesting a `functionalLevel` **lower** than the current level is refused — the `RaisingFunctionalLevel` condition goes to `DowngradeRejected` and nothing is attempted.
:::

During the raise (condition `RaisingFunctionalLevel = True`), the operator suspends the eviction of a dead DC and graceful scale-down: no DC is removed during the rollout, and these actions resume once the target is reached. Do not delete a DC pod by hand during a raise either.

### Tracking

- `status.functionalLevel`: the **current** level of the domain (read from the directory). It rises towards `spec.functionalLevel` once the rollout is complete.
- Condition `RaisingFunctionalLevel`: `True`/`Raising` during the raise, `False`/`AtTarget` once reached, `False`/`DowngradeRejected` if a lower level was requested.

## Migration from a Windows AD (`joinExisting`)

`spec.joinExisting` switches provisioning to **takeover** mode: rather than creating a fresh domain, the DCs **join** an existing Windows Active Directory forest, replicate the directory, and then take over its FSMO roles (*lift-and-shift*). The detailed procedure (prerequisites, join Secret, role takeover, removal of the old DCs) is described in [Migration](/en/migration/).

## Password policy

### Delegation to built-in groups

By default the operator never writes outside `OU=cnds`. `spec.directory.allowedBuiltinGroups` — **empty by default** — is the allowlist of built-in groups (`Domain Admins`, `Backup Operators`, `GPO Creator Owners`…) that a [`SambaGroup`](/en/reference/group/) may **join** via its `memberOf`. Without an entry here, no group can target a built-in. The operator manages only the managed group's membership in the built-in (its DN), never the other members or the ACLs.

```yaml
spec:
  directory:
    rootOU: cnds
    allowedBuiltinGroups:
      - Domain Admins        # a SambaGroup may then declare memberOf: [Domain Admins]
```

`spec.passwordPolicy` sets the **default password and lockout policy of the domain** (`samba-tool domain passwordsettings`), in **`Managed`** mode. Each field is **optional**: only what is set is enforced, the rest keeps Samba's current value. For **fine-grained per-user/group** policies (PSO), see the dedicated CRD [`SambaPasswordPolicy`](/en/reference/passwordpolicy/).

```yaml
spec:
  passwordPolicy:
    minLength: 12
    complexity: true
    historyLength: 24
    minAgeDays: 1
    maxAgeDays: 90              # 0 = never expires
    lockoutThreshold: 5        # 0 = no lockout
    lockoutDurationMinutes: 30
    lockoutResetMinutes: 30
```

| Field | `samba-tool` | Meaning |
| --- | --- | --- |
| `minLength` | `--min-pwd-length` | Minimum length (characters). |
| `complexity` | `--complexity` | Requires the AD complexity rules. |
| `historyLength` | `--history-length` | Remembered passwords (cannot be reused). |
| `minAgeDays` | `--min-pwd-age` | Minimum age before a change (days). |
| `maxAgeDays` | `--max-pwd-age` | Maximum age before expiry (days; **0 = never**). |
| `lockoutThreshold` | `--account-lockout-threshold` | Failures before lockout (**0 = disabled**). |
| `lockoutDurationMinutes` | `--account-lockout-duration` | Lockout duration (minutes). |
| `lockoutResetMinutes` | `--reset-account-lockout-after` | Window to reset the counter (minutes). |

The agent (on the **PDC**, the only writer) reads the current state and writes **only** the fields that differ, then re-checks on each resync (drift correction). In `Detached`, the policy is left to the admin (RSAT).

## `status`

| Field | Description |
| --- | --- |
| `domainSID` | Domain SID, fixed at provision time and never modified. |
| `functionalLevel` | **Current** AD functional level of the domain, read from the directory. Rises towards `spec.functionalLevel` when all DCs have rolled. |
| `health` | Aggregated health of the domain: `OK`, `Degraded`, `Critical` or `Unknown`. `healthMessage` gives the detail (e.g. which DC is down). Distinct from `Ready`: a domain that is served but with one DC missing is `Ready=True` / `health=Degraded`. |
| `healthMessage` | Human-readable text explaining `health`. |
| `domainControllers[]` | k8s ↔ AD mapping per DC: `name` (the **Pod**, e.g. `corp-dc-0`), `netbiosName` (e.g. `DC-0`), `hostname` (dNSHostName), `ready`, `provisioned` (the DC was indeed provisioned/joined — never reset), `address` (registered address), `reachable` (the agent's status API responds), `fsmoRoles` (so which Pod carries which role). See [AD naming and identity](/en/naming-identity/). |
| `dns.nameservers` | Addresses to use as DNS server (workstations, pods' `dnsConfig`). |
| `dns.coreDNSStub` | Conditional-forwarding block to add yourself to a CoreDNS, if you wish. |
| `conditions` | See below. |

### Conditions

| Type | Meaning |
| --- | --- |
| `Ready` | All DCs serve clients. Waiting reasons: `WaitingForAddress`, `WaitingForCertificate`, `WaitingForPod`, `RestartingToApplyChanges`, `AdminSecretMissing`, `InvalidConfiguration`, `LifecycleError`. |
| `Provisioned` | The domain exists on the first DC's volume. |
| `DataLoss` | The last DC's volume disappeared after provisioning. The operator **never reprovisions**: [restore a backup](/en/reference/backup/#restauration). |
| `SecurityProfileWeakened` | An override weakens the `Hardened` profile; the message lists the settings. |
| `RaisingFunctionalLevel` | `True`/`Raising` during a functional-level raise (destructive actions are paused); `False`/`AtTarget` once reached; `False`/`DowngradeRejected` if a lower level is requested. |
| `DNSRegistered` | Does each DC resolve its own records (A on the Service address, SRV `_ldap._tcp` that names it): `True`/`DNSRegistered` ok; `False`/`DNSRegistrationFailed` (sustained failure, message = the DC and the cause); `Unknown`/`DNSChecking` (grace window after startup). **Separate from `Ready`**: a DNS issue is visible without taking the DC out of the Service. |

## Objects created

For a domain `corp`:

| Object | Name | Role |
| --- | --- | --- |
| Pod | `corp-dc-0` | The DC. Hostname `dc-0`, unprivileged (7 capabilities). Init container `install-agent` (CNDS agent from the operator image), `samba` container launched by the agent. |
| PersistentVolumeClaim | `corp-dc-0` | `/var/lib/samba`: database, configuration, SYSVOL. |
| Service | `corp-dc-0` | Stable address of the DC, registered in the AD zone. |
| Service | `corp` | ClusterIP entry point to the ready DCs. |
| ConfigMap | `corp-dc-0-config` | Generated `smb.conf`. |
| Certificate / Secret | `corp-dc-0` / `corp-dc-0-tls` | LDAPS certificate (SAN: `dc-0.<zone>`, `<zone>`, Service names, address). |
| Secret | `corp-admin` | Administrator password, if it is generated. |
| PodDisruptionBudget | `corp-dc-pdb` | **Multi-DC only**: `maxUnavailable=1` — a drain takes down only one DC at a time. Absent (and removed) in single-DC. |

The domain name is capped at **13 characters** because it prefixes all these objects (Service names ≤ 63) — see [AD naming and identity](/en/naming-identity/).

## Lifecycle

Summary; the detail (version upgrade, functional-level raise, scale up/down, teardown) is in [Lifecycle & upgrades](/en/lifecycle/).

- **Creation**: the operator waits for the Service address, then the certificate, then starts the root DC and provisions the domain **only once**; the following DCs **join** the domain one after another. A marker on the volume and `status.domainSID` prevent any second provision.
- **Pod restart**: same identity, same volume, neither provision nor join.
- **Configuration, image or certificate change**: the DC pods are recreated **one by one** to apply it (`spec-hash` lever). Multi-DC: the domain stays served; single-DC: a brief outage.
- **Existing volume** (domain recreated with `Retain`): the domain on the volume is taken over as-is.
- **Deletion**: finalizer; pods, Services, ConfigMap and certificate are deleted; the volume and the admin Secret follow `reclaimPolicy`.
