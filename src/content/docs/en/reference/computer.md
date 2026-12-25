---
title: "SambaComputer"
---

`SambaComputer` (`cnds.dev/v1alpha1`, short name `scomp`) declares a **computer (machine) account** and has the controller's agent emit an **Offline Domain Join (ODJ) blob** into a Secret, so a machine can join the domain **offline** — a VM's first boot, a golden image, an air-gap — without an interactive credential and without NTLM. `Managed` mode only.

For a single workstation with network access, prefer the [online Kerberos join](/en/join-windows/): the machine joins itself, with nothing to pre-provision. `SambaComputer` targets **offline** and **bulk** provisioning.

## Example

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaComputer
metadata:
  name: poste01
  namespace: ad
spec:
  domainRef:
    name: corp
  name: POSTE01                 # machine NetBIOS name
  ouRef:
    name: workstations          # optional: OU to create the account in
  odjBlobSecretName: poste01-odj
```

## `spec` fields

| Field | Default | Description |
| --- | --- | --- |
| `domainRef` | required | The target `SambaDomain` (Managed). |
| `name` | required | Machine NetBIOS name (≤15 characters), immutable. The account is `NAME$`, the dNSHostName `name.<zone>`. |
| `ouRef` | — | `SambaOrganizationalUnit` to create the computer account in; absent, it goes under the managed root OU. Link GPOs to that OU to have them apply to the machine. |
| `odjBlobSecretName` | required | Secret the agent writes the ODJ blob into (key `odj.blob`). The agent writes it by delete+create and stamps the owner reference itself; the operator never reads it. |
| `deletionPolicy` | `Delete` | `Delete` removes the computer account when the resource is deleted; `Orphan` leaves it in place. |

## Status

| Field | Description |
| --- | --- |
| `netbiosName` | The account's NetBIOS / sAMAccountName (`NAME$`). |
| `blobSecretRef` | The Secret carrying the ODJ blob, once written. |
| `objectGUID` / `dn` | Directory identity of the computer account. |
| `conditions` | `Ready` when the account and the blob are provisioned. |

## Consuming the blob (Windows VM)

The Secret carries the ODJ blob (key `odj.blob`). On Windows it is applied at **provisioning**, not through a plain file mount:

- **KubeVirt VM**: surface the Secret as a `sysprep` or `cloudInitConfigDrive` volume; a first-boot script (cloudbase-init) runs `djoin /requestODJ /loadfile <blob> /windowspath C:\Windows /localos`, or the unattend *OfflineDomainJoin* setting applies it.
- On reboot, the machine brings up its secure channel over Kerberos.

## Verify

After first boot the machine is joined **offline**: it has not yet contacted the controller. The secure channel comes up on the **first contact** with the domain — the machine must use the controller as its DNS server. Check from the machine:

```powershell
nltest /sc_verify:corp.example.org   # Trust Verification Status = NERR_Success
Test-ComputerSecureChannel           # True
```

The channel, like everything else (`gpupdate`, SYSVOL access, `klist` tickets), goes over **Kerberos — never NTLM**, so it works against a `Hardened` domain. If `Test-ComputerSecureChannel` returns `False` before any contact with the controller, `nltest /sc_reset:corp.example.org` forces the channel to be established.

## How it works, and security

- The controller's agent (the PDC role holder) creates the account and generates the blob with `net offlinejoin provision`, authenticating over **Kerberos as the controller's own machine identity** (`-P --use-kerberos=required`): no admin password, no NTLM — compatible with the `Hardened` profile. It first delegates, idempotently, the *create computer* right on the target OU to Enterprise Domain Controllers.
- The blob is **single-use**: it carries the machine account password. It is written once; once a machine has consumed it, that machine owns the account and rotates its own password. **For a fresh blob, delete and recreate the `SambaComputer`** — never reuse the same blob on two machines (the second would invalidate the first's secure channel).
- The operator never reads the Secret; the in-DC agent does all directory writes. See [Security model](/en/security/).

## At scale and VDI

One blob = one account = one machine, never shared. For a fleet, declare one `SambaComputer` per machine → one Secret each → one VM each joining at first boot, in GitOps. A VDI broker (Citrix MCS, VMware Horizon) does not go through `SambaComputer`: it provisions its own machine accounts against the domain with its delegated service account.

## See also

- [Join a Windows workstation](/en/join-windows/) — online Kerberos join, the recommended path for a single workstation.
- [Directory objects](/en/reference/directory/) — users, groups, OUs, DNS.
