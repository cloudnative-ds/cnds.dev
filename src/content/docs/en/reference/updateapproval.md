---
title: "UpdateApproval"
---

> Subsystem overview: [Windows updates (WSUS replacement)](/en/windows-updates/).

`UpdateApproval` (`updappr`) selects which updates (by KB or GUID) the server offers, and to which groups of clients. Nothing is deployed until it is approved: `update-server` offers a machine only the updates approved for its target group (*client-side targeting*: a GPO sets `TargetGroup` on the machine, which announces it in `SyncUpdates`). Hence the ring-based deployment: `Test` → `Pilot` → `Production`.

```yaml
apiVersion: cnds.dev/v1alpha1
kind: UpdateApproval
metadata:
  name: dec-2022-pilot
  namespace: ad
spec:
  serverRef:
    name: corp
  updates:
    - kb: "5021249"            # by KB (resolved server-side, expanded to its bundle)
    # - guid: 6ab34e3a-…       # …or by GUID
  autoApprove:
    classifications: ["Security Updates", "Critical Updates"]  # …or by rule (see below)
  targets:
    - targetGroup: "Pilot"     # offered to group "Pilot"
    # - allClients: true       # …or to ALL groups (group "*")
```

The operator aggregates all the `UpdateApproval` resources of a server into an `approvals.json` policy per group, mounted as a ConfigMap in `update-server`. A KB absent from the mirror is reported in the `status` (condition `Approved=False`).

The client-side assignment of the target group is done by GPO — see [Directing machines to the server](/en/reference/updateserver/#directing-machines-to-the-server).

## Rule-based approval (`autoApprove.classifications`)

In addition to the explicit `updates` list, `autoApprove.classifications` approves **any software update** of a Windows classification (`Security Updates`, `Critical Updates`, `Update Rollups`…). The server expands the rule against its catalog (an update belongs to a classification when its prerequisite graph contains the matching category GUID): new updates of the classification are approved **as they arrive**, without maintaining a KB list. Names are case-insensitive. The rule applies to the same `targets` as the approval; combine it with ring-based deployment (approve a classification first on `Pilot`, then `Production`).
