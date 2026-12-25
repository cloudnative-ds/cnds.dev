---
title: "GPOs outside the operator, adoption and hardening"
---

Manage GPOs created outside CNDS, adopt them under management, and the behaviour of persistent registry values.

## GPOs created outside the operator

A GPO created outside the operator — by hand (`samba-tool gpo create`, RSAT), by another tool, or left behind by a switch to `Detached` mode — applies to clients but is described by no `SambaGroupPolicy`.

The PDC role holder periodically scans the `groupPolicyContainer` objects under `CN=Policies` and compares them to the set owned by the domain's `SambaGroupPolicy` resources. The orphaned GPOs, apart from the domain's two default GPOs, are reported in a `GPOUnmanaged` condition on the `SambaDomain`:

```console
$ kubectl get sambadomain corp -o jsonpath='{.status.conditions[?(@.type=="GPOUnmanaged")].message}'
2 group polic(y/ies) present in the directory but owned by no SambaGroupPolicy
(TEST machine domain {636791C8-...}, ...); created out of band — left in place for an admin to review/import/remove
```

The operator never removes a foreign GPO: it reports it, and the admin reviews it, re-imports it or removes it. `GPOUnmanaged=False` (`AllManaged`) when every GPO is owned by a `SambaGroupPolicy`.

### Adopting an existing GPO

To import a foreign GPO under management rather than recreate it, set `spec.adoptGUID` with the GUID shown in `status.unmanagedGPOs`:

```yaml
spec:
  domainRef:
    name: corp
  adoptGUID: "{DEA9807A-D7A1-4AE0-AB8C-D3B21CF1634B}"   # existing GPC, taken over in place
```

On the first reconciliation, the operator adopts this GPC (`status.guid = adoptGUID`, no duplicate). Deleting the CR afterwards (deletionPolicy `Delete`) cleanly unlinks and removes the GPC.

As long as the CR does not declare an aspect, the operator takes ownership only and leaves the existing one in place:

- `spec.registry` absent → the `Registry.pol` is kept (not rewritten empty);
- `spec.links` absent → the existing links are kept (`links: []` explicitly means "no links");
- `spec.displayName` absent → the name is kept.

Declaring one of these fields hands it back to the CR's control. Adopting a GPO and then deleting it therefore never destroys it in the meantime.

To pre-fill the CR before adoption, `SambaDomain.status.unmanagedGPODetails` gives, per unmanaged GPO: its `links` (container DNs), its `registry` (the `Registry.pol` decoded to `policy.json`, ready for a ConfigMap) and `otherExtensions` (the non-Registry CSEs — preferences, scripts, security — that CNDS does not reproduce).

## Persistent values ("tattooing")

Windows only removes a registry value at the end of a GPO if it is written to a managed hive: `Software\Policies\…` or `…\CurrentVersion\Policies\…`. A value written elsewhere (for example `System\CurrentControlSet\Control\Lsa`) remains on the machine after the GPO is removed — this is *tattooing*.

On each reconciliation, the keys of a `SambaGroupPolicy` outside a managed hive are reported in a `RegistryTattoo` condition on the resource:

```console
$ kubectl get sambagrouppolicy durcissement -o jsonpath='{.status.conditions[?(@.type=="RegistryTattoo")].message}'
1 registry key(s) write outside the managed Policy hives and will NOT revert when this GPO is
unlinked (System\CurrentControlSet\Control\Lsa); prefer typed security fields
```

The GPO applies anyway; the operator reports what will not revert. `RegistryTattoo=False` (`AllManaged`) when all keys are under a managed hive.

### Typed security options (`spec.securityOptions`)

For the NTLM/SMB *Security Options*, which tattoo by nature, prefer the typed fields over raw registry. The operator writes an explicit value in each state, which allows reverting by setting the non-hardened value rather than removing the entry.

```yaml
spec:
  securityOptions:
    smbSigningClient: true        # LanmanWorkstation\…\RequireSecuritySignature = 1 (false = 0)
    smbSigningServer: true        # LanManServer\…\RequireSecuritySignature = 1
    lmCompatibilityLevel: 5       # Lsa\LmCompatibilityLevel 0–5 (5 = NTLMv2 only; 3 = modern default)
    outgoingNTLMTraffic: 2        # Lsa\MSV1_0\RestrictSendingNTLMTraffic 0=allow 1=audit 2=deny
```

To revert, set the non-hardened value (`smbSigningClient: false`, `lmCompatibilityLevel: 3`, `outgoingNTLMTraffic: 0`): the operator rewrites it on the client. A nil field is not managed. These fields are merged with `registry` and rendered on the Machine side; they do not trigger the `RegistryTattoo` alert.

## Visual editing

The [web console](/en/console-web/) edits GPOs visually: links and inheritance, modeling, and a policy editor that reads the administrative templates (ADMX) and writes the `policy.json`. The contract remains UI → JSON → ConfigMap → `SambaGroupPolicy`, and the UI goes through pending changes (diffs, YAML, GitOps export) before writing.

- **Template store**: the administrative templates are ConfigMaps labeled `cnds.dev/policy-definitions=true` in the domain's namespace. Adding templates amounts to adding a ConfigMap. A base set is bundled into the plugin.
- **Adoption**: a GPO created outside CNDS appears in the console with its extensions; an "Adopt into CNDS" button produces the corresponding `SambaGroupPolicy` (`adoptGUID`).
- **Tattooing**: the settings that tattoo the registry are flagged there, as with `RegistryTattoo`.

![Policy inheritance on an OU](/assets/ui/gpo-heritage.png)

![New GPO linked to an OU](/assets/ui/gpo-nouvelle.png)

