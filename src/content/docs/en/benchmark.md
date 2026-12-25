---
title: "Footprint compared to a Windows DC"
---

This page compares the footprint of a domain controller served by CNDS (Kubernetes pod) to that of a Windows Server 2022 controller (virtual machine), controller against controller. The figures include the axis where Windows is ahead.

## Conditions

- **CNDS controller**: a pod with the shipped `podDefaults` — `requests` equal to the `limits`, **Guaranteed** QoS, 1 GiB of memory and 500m of CPU — on a block StorageClass.
- **Windows controller**: a Windows Server 2022 Standard VM, 4 vCPU and 8 GiB, controller of a standalone domain.
- Both at rest, with no client, a single controller.

## Results

| Metric | CNDS controller (pod) | Windows controller (VM) | Gap |
| --- | --- | --- | --- |
| **RAM used** | **311 MiB** | **2.3 GiB** | **~7.4× less** |
| **RAM/CPU reserved** | **1 GiB + 500m** (Guaranteed, default) | **8 GiB + 4 vCPU** | **~8× less** |
| **Start-to-ready** | **~5 s** (pod created → LDAP serving) | **~75 s** (VM started → AD serving) | **~15× faster** |
| **CPU at rest** | 0.225 core | ~0.04 core (1% of 4 vCPU) | *Windows ahead* |

### Memory

The CNDS controller uses ~311 MiB at rest. By default the operator sets its `requests` equal to the `limits` (**Guaranteed** QoS, `podDefaults.dc` = 1 GiB / 500m): it is never evicted. These values are overridable per CR (`SambaDomain.spec.resources`). The Windows controller reserves 8 GiB and 4 vCPU hard, whatever its load.

The 1 GiB default leaves margin for the startup peak: the provision or the join (smbd, winbindd, kdc, dns and ldap in parallel) climbs to ~633 MiB, which a 512 MiB default would OOMKill at boot. At the scale of a single Windows controller's **reserved** footprint (8 GiB), you fit ~8 CNDS controllers; relative to the **actual** consumption (311 MiB), it is ~7× less.

### Start-to-ready

From the pod starting to the controller actually serving — first successful LDAP `ldbsearch` on the rootDSE — : ~5 s. A "warm" start, image cached and directory database on the PVC: this is the relevant time for a reschedule, a failover or an upgrade.

On the Windows side, from the VM starting to the **Directory Service 1394** event ("AD DS ready"): ~75 s, i.e. ~15× slower.

### CPU at rest

The only axis where Windows is ahead: ~0.04 core at rest versus 0.225 core for the pod. The overhead comes from the agent's reconciliation loops and the KCC, not from `smbd`; it is tuned via the resync interval.

## Methodology

- **RAM used**: `/sys/fs/cgroup/memory.current` of the `samba` container (pod); *Performance* tab of the Task Manager (Windows).
- **CPU at rest**: delta of `cpu.stat` `usage_usec` over a 120 s window (pod); average *% utilization* (Windows).
- **Start-to-ready**: first effective AD service after a cold start — `ldbsearch -H ldap://localhost -s base -b "" currentTime` (Samba); *Directory Service* **1394** event at the VM start (Windows).
- **Reservation**: pod `requests`/`limits`; VM `spec.domain.cpu`/`memory`. The per-pod-type defaults, the Guaranteed QoS, `priorityClassName` and `runtimeClassName` (the Kata case) are described in [Installation › `podDefaults`](/en/install/).
