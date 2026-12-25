---
title: "Windows logs → SIEM (OpenWEC)"
---

Collect the event logs of the domain's **Windows members** (workstations, servers) into a SIEM, **with no third-party agent** on the machines, via **Windows Event Forwarding (WEF)** and the open-source collector [**OpenWEC**](https://github.com/cea-sec/openwec) (CEA, Rust, GPL-3.0).

CNDS does not deploy OpenWEC. It provides the Active Directory glue that WEF requires — a Kerberos service account ([`SambaServiceAccount`](/en/reference/serviceaccount/)), a DNS record ([`SambaDNSRecord`](/en/reference/dnsrecord/)) and the client-side GPO ([`SambaGroupPolicy`](/en/reference/grouppolicy/)). OpenWEC, you deploy alongside.

## Architecture

![WEF flow: Windows member → LoadBalancer Service :5985 → openwecd (collector) → SIEM; enabled by SambaServiceAccount (SPN+keytab) and SambaDNSRecord.](/assets/observability-siem-flow-en.svg)

The Windows client **pushes** its events (*source-initiated* mode) to the collector, authenticating with **Kerberos** on the SPN `http/<collector>`. The collector validates with the service account's **keytab** and writes the events to the configured output (here a file; for a real SIEM: Kafka/TCP/Redis in JSON).

The values to replace in the manifests that follow are marked `<…>`.

## Prerequisites

- A **Managed** `SambaDomain` domain (directory/GPO CRs only apply in Managed mode).
- A LoadBalancer IP pool (MetalLB…) routable from the Windows members.
- Cluster egress to `ghcr.io` (OpenWEC image).

## 1. Kerberos service account (`SambaServiceAccount`)

WEF authenticates on the **collector's SPN**. The WinRM client requests `host/<collector>` **since Windows Server 2025** (and `http/<collector>` on earlier versions) — CNDS registers **both** SPNs on the account and exports them in the keytab. On the OpenWEC side, set `service_principal_name` to the SPN your clients request: `host/<collector>` for a Server 2025+ fleet, `http/<collector>` otherwise, or **two `[[collectors]]`** (one per SPN, each on a distinct `(address, port)`) for a mixed 2022+2025 fleet. A mismatched SPN makes collector-side authentication fail (with the misleading message "Kerberos flags not compliant"). CNDS ships **no forwarder** (the native Windows WEF forwarder does the push): the integration is purely **GPO**. A mixed fleet therefore means **two collectors → two URLs** → **two `SambaGroupPolicy` WEF** (one per URL), each **targeted at the matching OS** (dedicated OU, or a WMI filter on the version) — a single collector does not accept both SPNs. *(A single GPO carrying an OS-conditional `SubscriptionManager` value would use Group Policy Preferences + Item-Level Targeting — applied **client-side** by Windows, with Samba only storing the SYSVOL. `SambaGroupPolicy` today **ingests** `Registry.pol`, not GPP Preferences; hence two GPOs until it can ingest that format.)*

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaServiceAccount
metadata:
  name: wec
  namespace: <NAMESPACE>
spec:
  domainRef:  # e.g. corp
    name: <DOMAIN>
  sAMAccountName: svc-wec
  secretName: wec-bind
  keytabSecretName: wec-keytab           # Secret produced, key krb5.keytab
  servicePrincipalNames:
    - http/<COLLECTOR_FQDN>              # e.g. wec.corp.example.org
    - host/<COLLECTOR_FQDN>
```

## 2. LoadBalancer Service + DNS

```yaml
apiVersion: v1
kind: Service
metadata:
  name: openwec
  namespace: <NAMESPACE>
  labels:
    app: openwec
spec:
  type: LoadBalancer
  selector:
    app: openwec
  ports: [{name: wef, port: 5985, targetPort: 5985, protocol: TCP}]
```

Note the assigned IP (`kubectl get svc openwec -n <NAMESPACE>`), then publish the DNS:

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaDNSRecord
metadata:
  name: wec
  namespace: <NAMESPACE>
spec:
  domainRef:
    name: <DOMAIN>
  name: wec                              # → <COLLECTOR_FQDN>
  type: A
  data: ["<LB_IP>"]                      # the LoadBalancer Service IP
```

## 3. OpenWEC (collector)

Config in a ConfigMap:

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: openwec-conf
  namespace: <NAMESPACE>
data:
  openwec.conf.toml: |
    [server]
    keytab = "/etc/openwec.keytab"
    [database]
    type = "SQLite"
    path = "/var/lib/openwec/db/openwec.sqlite"
    [[collectors]]
    hostname = "<COLLECTOR_FQDN>"
    listen_address = "0.0.0.0"
    [collectors.authentication]
    type = "Kerberos"
    service_principal_name = "http/<COLLECTOR_FQDN>@<REALM>"   # REALM in UPPERCASE
```

A **subscription** (file loaded at startup from `/etc/openwec.d/` — the recommended method; the `openwec subscriptions` CLI is deprecated):

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: openwec-subs
  namespace: <NAMESPACE>
data:
  security.toml: |
    uuid = "<UUID>"                      # generate: uuidgen
    name = "security"
    query = """
    <QueryList>
      <Query Id="0">
        <Select Path="Security">*</Select>
        <Select Path="System">*</Select>
        <Select Path="Application">*</Select>
      </Query>
    </QueryList>
    """
    [options]
    enabled = true
    uri = "/subscription"                # must match the GPO's URI (§5)
    [[outputs]]
    driver = "Files"                     # for a real SIEM: Kafka / Tcp / Redis
    format = "Json"                      # Raw also available
    config = { path = "/var/lib/openwec/data/messages" }
```

Deployment (a single replica — SQLite = one writer only; `fsGroup: 1000` = the uid/gid of the `openwec` user, **mandatory** otherwise the DB will not open):

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: openwec
  namespace: <NAMESPACE>
  labels:
    app: openwec
spec:
  replicas: 1
  selector:
    matchLabels:
      app: openwec
  template:
    metadata:
      labels:
        app: openwec
    spec:
      securityContext:  # cf. Troubleshooting
        fsGroup: 1000
      containers:
        - name: openwecd
          image: ghcr.io/cea-sec/openwec:latest  # pin by digest in prod
          ports: [{containerPort: 5985}]
          volumeMounts:
            - name: conf
              mountPath: /etc/openwec.conf.toml
              subPath: openwec.conf.toml
              readOnly: true
            - name: subs
              mountPath: /etc/openwec.d/
              readOnly: true
            - name: keytab
              mountPath: /etc/openwec.keytab
              subPath: krb5.keytab
              readOnly: true
            - name: db
              mountPath: /var/lib/openwec/db
            - name: data
              mountPath: /var/lib/openwec/data
      volumes:
        - name: conf
          configMap:
            name: openwec-conf
        - name: subs
          configMap:
            name: openwec-subs
        - name: keytab
          secret:
            secretName: wec-keytab
        - name: db
          persistentVolumeClaim:
            claimName: openwec-db
        - name: data
          persistentVolumeClaim:
            claimName: openwec-data
```

(+ two PVCs `openwec-db` and `openwec-data`, `ReadWriteOnce`.)

## 4. Configure the Windows clients — `SambaGroupPolicy`

This is where CNDS does the domain-side work: a GPO linked to the root (or to an OU) that configures **all Windows members** to forward to the collector. The ConfigMap carries the registry entries, the `SambaGroupPolicy` pushes it into SYSVOL.

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: wef-gpo
  namespace: <NAMESPACE>
data:
  policy.json: |
    [
      {
        "class": "MACHINE",
        "keyname": "Software\\Policies\\Microsoft\\Windows\\EventLog\\EventForwarding\\SubscriptionManager",
        "valuename": "1", "type": "REG_SZ",
        "data": "Server=http://<COLLECTOR_FQDN>:5985/<URI>,Refresh=3600"
      },
      {
        "class": "MACHINE",
        "keyname": "System\\CurrentControlSet\\Services\\WinRM",
        "valuename": "Start", "type": "REG_DWORD", "data": 2
      }
    ]
---
apiVersion: cnds.dev/v1alpha1
kind: SambaGroupPolicy
metadata:
  name: wef
  namespace: <NAMESPACE>
spec:
  domainRef:
    name: <DOMAIN>
  displayName: "Windows Event Forwarding → OpenWEC"
  links:
    - domainRoot: true                 # all members; or target an OU
  registry:
    configMapRef:
      name: wef-gpo
    key: policy.json
```

Points to adapt:

- `<URI>` in the URL `Server=…/<URI>` **must be identical** to the subscription's `uri` (§3). E.g. `/subscription`.
- `Refresh=3600`: interval (s) at which the client re-enumerates the subscriptions. Set `30` to test, `3600` in production.
- `WinRM\Start=2` (Automatic) ensures the WinRM service starts. A **restart** (or a `gpupdate /force` + service start) is required to apply it.
- **`Security` channel**: the forwarder (Network Service) must be a member of the **Event Log Readers** group to read it. Otherwise, use `System`/`Application`. (Restrict to those channels in that case.) This is a group membership, to be managed separately (Restricted Groups GPO or manually).

## 5. Verify

On a Windows member: `gpupdate /force` then restart (or start WinRM). Generate an event:

```powershell
eventcreate /t information /id 777 /l application /so WECTEST /d "test openwec"
```

On the collector side, the event should appear in the output:

```bash
kubectl exec deploy/openwec -n <NAMESPACE> -- sh -c "tail /var/lib/openwec/data/messages"
# → <Event …><Provider Name='WECTEST'/><EventID>777</EventID>…<Computer><client FQDN></Computer>…
```

## Outputs to SIEM

The `Files` driver is for testing. For a real SIEM, use a streaming driver in the subscription's `[[outputs]]`: **Kafka**, **Tcp** (TLS + client cert possible), **Redis** (LPUSH), **UnixDatagram**; format **Json**. ⚠️ OpenWEC does not guarantee exactly-once (an event may be written several times) → plan for deduplication downstream.

## Troubleshooting

Common symptoms and their resolution:

| Symptom | Cause | Resolution |
| --- | --- | --- |
| openwecd pod in CrashLoop, `db init` → `unable to open database file` (SQLite code 14) | PVC mounted as `root:root`, the process runs as user `openwec` (uid/gid **1000**) | `securityContext.fsGroup: 1000` on the pod → the kubelet chowns the volumes |
| `WARN server::subscription - There are no active subscriptions!` in a loop although the subscription exists and is `enabled` | openwecd reads the subscriptions **at startup** only (no live reload) | After loading a subscription, **`kubectl rollout restart deploy/openwec`** |
| `openwec subscriptions load` → `UNIQUE constraint failed: subscriptions.name` | A load with a **new uuid** but the **same `name`** as an existing subscription | Use the **same uuid** (update), or `subscriptions delete <name>` first. Better: manage the subscriptions via **files in `/etc/openwec.d/`** (ConfigMap), the CLI is deprecated |
| `openwec subscriptions load` hangs then `Aborted` | The CLI asks for an interactive confirmation (no TTY in `kubectl exec`) | `-k/--keep`, or `echo Y \| kubectl exec -i …` |
| The Windows client forwards nothing, no request on the collector side | WinRM not started, or the GPO not applied | WinRM set to Automatic + started, `gpupdate /force` + reboot, check `Resolve-DnsName <COLLECTOR_FQDN>` and `Test-NetConnection <COLLECTOR_FQDN> -Port 5985` |
| `System`/`Application` events OK but **`Security` missing** | The forwarder (Network Service) is not allowed to read the Security channel | Add Network Service to the **Event Log Readers** group (Restricted Groups or manual) |
| Authentication refused (401 / Kerberos) | SPN `http/<collector>` not registered, DNS missing, keytab missing/wrong realm | Check the `SambaServiceAccount` (SPNs + keytab), the `SambaDNSRecord`, and `service_principal_name` = `http/<COLLECTOR_FQDN>@<REALM>` (realm in UPPERCASE) |
