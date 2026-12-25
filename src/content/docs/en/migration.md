---
title: "Migration from an existing AD (`joinExisting`)"
---

`SambaDomain.spec.joinExisting` joins an existing Active Directory forest instead of provisioning a brand-new domain. The root DC joins the forest — a real Windows AD or another CNDS domain — as a writable domain controller, then the operator transfers the FSMO roles from the original DCs to the CNDS DCs. The original DCs can then be decommissioned. The forest and the SID are preserved: this is a *lift-and-shift* migration.

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaDomain
metadata:
  name: corp
spec:
  realm: CORP.EXAMPLE.ORG          # MUST equal joinExisting.realm
  management: Managed
  joinExisting:
    realm: CORP.EXAMPLE.ORG
    netbiosName: CORP
    dcAddresses:                    # the existing writable DCs (reachable from the cluster)
      - 10.0.0.10
    joinSecretRef:  # Secret: "username" and "password" keys
      name: join-creds
  dcs:
    - name: dc  # as many CNDS DCs as the target
      count: 1
```

The join Secret carries credentials allowed to promote a DC in the forest (Domain Admin, or an equivalent delegated account). They are used only once; after the join, the DC authenticates with its own machine account. Delete or rotate the Secret afterward.

The join and the replication happen over Kerberos, consistent with the hardened profile: the original DC must serve Kerberos at the provided addresses.

## Flow

1. **Join.** The root DC joins the forest as a writable DC (DRS replication from the `dcAddresses`), instead of provisioning. The AD DNS zone, the schema and the objects come from the existing forest.
2. **FSMO takeover.** The operator's FSMO convergence transfers the 7 roles from the original DCs to the CNDS DCs, according to `spec.dcs` — graceful transfers, never a *seize*. Pin them with `spec.dcs[].roles` (see [Lifecycle](/en/lifecycle/)).
3. **Decommission.** Once the roles are taken over and replication has converged, remove the old DCs on the source side.

:::caution[`joinExisting` is immutable]
This field can only be set when the `SambaDomain` is created. `spec.realm` must equal `joinExisting.realm`, and `spec.restore` and `spec.joinExisting` are mutually exclusive.
:::

## See also

- For a file server to join an external Windows AD **without** taking it over: [`SambaFileServer.spec.externalDomain`](/en/reference/fileserver/).
- For a read-only replica at the edge: [`SambaDomainRO`](/en/reference/rodc/).
