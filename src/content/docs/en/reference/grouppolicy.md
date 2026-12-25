---
title: "SambaGroupPolicy"
---

`SambaGroupPolicy` (`cnds.dev/v1alpha1`, short name `sgp`) declares a group policy (GPO) and its links. It is applied by the DC pod agent, and is only available on a `Managed` domain.

## Example

The settings live in a `ConfigMap` (`samba-tool gpo load` format), not in the CR:

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: baseline-pol
  namespace: ad
data:
  policy.json: |
    [
      {"keyname":"Software\\Policies\\Mozilla\\Firefox","valuename":"Homepage","class":"USER","type":"REG_SZ","data":"https://intranet"},
      {"keyname":"Software\\Policies\\Microsoft\\Windows\\WindowsUpdate","valuename":"NoAutoUpdate","class":"MACHINE","type":"REG_DWORD","data":0}
    ]
---
apiVersion: cnds.dev/v1alpha1
kind: SambaGroupPolicy
metadata:
  name: baseline
  namespace: ad
spec:
  domainRef:
    name: corp
  displayName: Baseline
  registry:
    configMapRef:  # default key: policy.json
      name: baseline-pol
  links:
    - ouRef:  # or - domainRoot: true
        name: workstations
```

## Fields

| Field | Description |
| --- | --- |
| `domainRef` | The target `SambaDomain` (Managed). |
| `displayName` | Display name of the GPO (default: `metadata.name`). |
| `registry.configMapRef` / `registry.key` | ConfigMap carrying the JSON of registry entries (default key `policy.json`). Absent = empty GPO. |
| `links[].ouRef` / `links[].domainRoot` / `links[].rootOU` | Linked containers: a `SambaOrganizationalUnit` OU (`ouRef`), the domain root (`domainRoot: true`), or the managed root OU `OU=<spec.directory.rootOU>` (`rootOU: true`). The declared set is enforced. |
| `deletionPolicy` | `Delete` (default) removes the GPO and its links; `Orphan` leaves it. |

### Registry entry format

```json
{"keyname":"Software\\Policies\\...","valuename":"X","class":"MACHINE|USER|BOTH","type":"REG_SZ","data":...}
```

Types: `REG_SZ`, `REG_EXPAND_SZ`, `REG_DWORD`, `REG_QWORD`, `REG_BINARY` (list of bytes), `REG_MULTI_SZ` (list of strings). `class` splits the entry between `Machine/` and `User/` in the GPO.


## Preferences and advanced management

Group Policy Preferences (GPP) and Item-Level Targeting (ILT) — 19 preference types — are on a dedicated page: **[Preferences (GPP)](../grouppolicy-preferences/)**.

Managing GPOs created outside the operator, adopting them (`adoptGUID`), registry tattooing and typed security options: **[GPOs outside the operator, adoption and hardening](../grouppolicy-adoption/)**.
## Status

| Field | Description |
| --- | --- |
| `guid` | GUID of the GPO (`{UPPER-HEX}`), fixed at creation. |
| `dn` | DN of the `groupPolicyContainer`. |
| `version` | Applied version (`GPT.INI` / `versionNumber`). The computer and user counters are incremented independently: a change affecting only one class increments only its counter. |
| `machineContentHash` / `userContentHash` | Hash of the rendered `Registry.pol` per class. |
| `contentHash` | Fingerprint of the rendered `Registry.pol`; the content is only rewritten — and `version` incremented — when it changes. |
| `links` | Containers currently linked. |
| `conditions` | `Ready`. |


## Verifying application

The effective application is verified on a Windows machine joined to the domain (`gpupdate /force`, `gpresult /r`); on a Linux member, `samba-gpupdate --rsop`.
