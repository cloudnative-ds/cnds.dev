---
title: "Windows updates (WSUS replacement)"
---

:::note[Microsoft-equivalent component]
CNDS covers the functions of WSUS through the publicly documented `MS-WUSP` and `MS-WSUSSS` protocols, with no Microsoft code or reverse engineering. `WSUS` and `Windows` are trademarks of Microsoft. See [intellectual property and licenses](/en/legal/).
:::

CNDS **can serve the domain's machines an offline catalog of official Windows updates**, **without WSUS** — no IIS, no SQL Server — including **air-gapped**; the machines update themselves through their Windows Update Agent. An **MS-WUSP**-compatible server written in Go serves the same metadata fragments as Windows Update; a mirror speaks **MS-WSUSSS** to fetch metadata and content from Microsoft. Three resources (`cnds.dev/v1alpha1`) make up the subsystem; their fields are detailed in the [reference](/en/reference/updatemirror/).

## Two-zone model (airgap)

![Two-zone airgap model: UpdateMirror (Internet zone) writes the destination, replicated across the airgap, read by UpdateServer (isolated zone) which serves machines over MS-WUSP; UpdateApproval selects the KBs.](/assets/updates-flow-en.svg)

The subsystem separates an **Internet zone** from an **isolated zone**:

- **`UpdateMirror`** (Internet zone, `CronJob`) mirrors metadata and content from Microsoft and writes them to a single **destination**.
- The **destination** is **replicated across the airgap** to the isolated zone.
- **`UpdateServer`** (isolated zone, `Deployment` + Service) reads that same destination and serves machines over **MS-WUSP** (`:8530`).
- **`UpdateApproval`** selects which updates are offered — by KB, GUID or classification — and to which client **rings** (e.g. Test → Pilot → Production). Nothing is offered until it is approved.

The mirror is a `CronJob` (updates arrive in waves, a periodic pull is enough); the server is a long-running `Deployment`.

## Storage and airgap crossing

The destination is a single backend served over **HTTP Range** (required by BITS and the WUA): **S3/Ceph** (ObjectBucketClaim), **OCI registry**, or **local PVC**. Crossing the airgap is an **ops action**, not orchestrated by the operator: registry replication (`oras cp`, Zot, Harbor), bucket sync, or physical media.

For a strict airgap, the **`update-mirror` binary runs standalone, outside the cluster** (`--local-dir`): it produces a tree you carry on physical media to the isolated zone, with no operator and no S3. In a half-airgap, mirror and server target the same destination, with no replication.

## Integrity: signed catalog

The mirror **signs** the published catalog (cosign, OCI 1.1 referrer); the isolated zone **verifies** the signature before serving. Key-based and airgap-native: no Fulcio, no Rekor, no network beyond the registry.

## Pointing machines

Machines scan the server through a **Windows Update GPO** (server URL + targeting ring), which the [web console](/en/console-web/) sets in one click ("Direct workstations to this server").

## Going further

CRD fields and details: **[UpdateMirror](/en/reference/updatemirror/)**, **[UpdateServer](/en/reference/updateserver/)**, **[UpdateApproval](/en/reference/updateapproval/)**, **[Storage, OCI & signing](/en/reference/updates-storage/)**.
