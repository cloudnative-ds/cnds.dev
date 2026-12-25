---
title: "LAPS (local administrator password)"
---

Windows LAPS rotates each machine's **local administrator** password and backs it up into the machine's own computer object in the directory. Every machine then has a **unique, rotated** local admin password instead of one shared secret that can be replayed from one machine to the next.

The Windows LAPS client is **built into** Windows (Server 2019/2022/2025, Windows 10/11 when patched). CNDS **prepares the directory**; the password is rotated and written by the Windows client (driven by a GPO) and read back with the native Windows tool (`Get-LapsADPassword`). **The operator never reads or stores the password.**

## Enable LAPS support

LAPS is enabled on the `SambaDomain`. The operator then extends the AD schema with the `msLAPS-*` attributes and lets each machine write its own attributes (the equivalent of `Set-LapsADComputerSelfPermission`).

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaDomain
metadata:
  name: corp
  namespace: ad
spec:
  # …
  directory:
    laps:
      schemaExtension: true
```

:::caution[Irreversible — back up first]
An Active Directory schema extension **cannot be removed**. Take a [`SambaDomainBackup`](/en/reference/backup/) before enabling it, and once it is `true` keep it `true` (removing the `laps` block only stops reconciling; the schema stays). The extension is applied **once**, by the PDC-emulator DC (schema master), idempotently.
:::

The operator **reloads the DC schema live** (`schemaUpdateNow` over the local privileged socket): the attributes are served **immediately**, with no restart. They are marked **confidential**: not readable without an explicit right.

## Client policy (GPO)

The Windows LAPS client is driven by policy under `HKLM\Software\Microsoft\Policies\LAPS`. Push it by GPO with a [`SambaGroupPolicy`](/en/reference/grouppolicy/) linked to the computers' OU:

| Value | Setting | Meaning |
| --- | --- | --- |
| `BackupDirectory` | `2` | Back up to Active Directory. |
| `ADPasswordEncryptionEnabled` | `0` | **Cleartext mode** (see the limitation below). |
| `PasswordLength` | e.g. `20` | Generated password length. |
| `PasswordAgeDays` | e.g. `30` | Rotation period. |
| `PasswordComplexity` | `4` | Upper + lower + digits + specials. |
| `AdministratorAccountName` | *(empty)* | Managed account; empty = the built-in local administrator. |

<details>
<summary>Full example: ConfigMap + SambaGroupPolicy</summary>

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: laps-policy
  namespace: ad
data:
  policy.json: |
    [
      {"keyname":"Software\\Microsoft\\Policies\\LAPS","valuename":"BackupDirectory","class":"MACHINE","type":"REG_DWORD","data":2},
      {"keyname":"Software\\Microsoft\\Policies\\LAPS","valuename":"ADPasswordEncryptionEnabled","class":"MACHINE","type":"REG_DWORD","data":0},
      {"keyname":"Software\\Microsoft\\Policies\\LAPS","valuename":"PasswordLength","class":"MACHINE","type":"REG_DWORD","data":20},
      {"keyname":"Software\\Microsoft\\Policies\\LAPS","valuename":"PasswordAgeDays","class":"MACHINE","type":"REG_DWORD","data":30},
      {"keyname":"Software\\Microsoft\\Policies\\LAPS","valuename":"PasswordComplexity","class":"MACHINE","type":"REG_DWORD","data":4}
    ]
---
apiVersion: cnds.dev/v1alpha1
kind: SambaGroupPolicy
metadata:
  name: laps
  namespace: ad
spec:
  domainRef:
    name: corp
  displayName: LAPS
  registry:
    configMapRef:
      name: laps-policy
  links:
    - ouRef:
        name: workstations   # the OU where the machines live
```

</details>

The machines must live in an **OU** the GPO can link to: the built-in `CN=Computers` container accepts no GPO. Use [`spec.directory.defaultComputerOURef`](/en/reference/sambadomain/) so joined machines land in a linkable OU.

Already-joined machines apply the policy at their next cycle, or immediately with `Invoke-LapsPolicyProcessing`.

## Read the password

An authorized administrator reads the current password from the directory with the native Windows tool:

```powershell
Get-LapsADPassword -Identity POSTE01 -AsPlainText
```

**Domain Admins** can read by default. To delegate reading to another group (without making them domain admins), use `Set-LapsADReadPasswordPermission -Identity <OU> -AllowedPrincipals <group>`.

## Limitation: encrypted mode (DPAPI-NG)

Windows LAPS can encrypt the password for an authorized group (DPAPI-NG, `ADPasswordEncryptionEnabled=1`). That mode relies on the group key distribution service (**GKDI/KDS**) served by the DC. Samba does not (yet) serve those keys to clients for DPAPI-NG: the machine fails at encryption (`0x80090034`). CNDS therefore uses the **cleartext mode with a confidential attribute + ACL**, which gives equivalent directory-side confidentiality (the attribute is readable only by authorized principals). Encrypted mode will be available once Samba serves GKDI.

## `spec.directory.laps` fields

| Field | Default | Description |
| --- | --- | --- |
| `schemaExtension` | — | Extends the AD schema with the Windows LAPS `msLAPS-*` attributes and the decryption control-access right, then lets machines write their own attributes. **Irreversible**; cannot go back to `false` once `true`. |
