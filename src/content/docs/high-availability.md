---
title: "High availability"
---

A CNDS domain survives the loss of a controller's node when three conditions hold: **more than one controller**, **networked storage** so their volumes can migrate, and **node remediation** that unblocks that migration. One more thing matters on the client side: its **DNS must not be a single point of failure**.

## More than one controller

`spec.dcs[].count > 1` deploys several DCs. The operator spreads the [seven FSMO roles](/fsmo/), holds a DC back from `Ready` until replication has converged, and sets a `PodDisruptionBudget` (at most one DC unavailable) so planned drains and upgrades never take the domain down.

## Client DNS without a SPOF — the domain DNS Service (automatic)

A Windows or Linux client that has **only one DC as its DNS server** has that DC as a **single point of failure**: if that DC goes down, DNS resolution goes down with it, the client finds **no** controller at all (even if other DCs are running) and authentication fails (`ERROR_NO_LOGON_SERVERS`).

For this the operator creates and maintains a **`<domain>-dns`** Service: a **single VIP** that spreads DNS (53 UDP+TCP) across **all ready DCs**. A DC that goes down **drops out** of the endpoints automatically, and the VIP keeps answering through the others.

![Clients point at a single DNS server, the domain VIP, which spreads across all ready DCs; a DC that is down drops out of the VIP automatically.](/assets/high-availability-dns-en.svg)

→ **Point your clients' DNS at this single IP.** No need to list every DC or to reconfigure clients when the set of DCs changes. The per-DC Services keep the individual addresses (targeted by the SRV records, for AD discovery and replication).

:::note[ClusterIP by default, LoadBalancer optional]
The DNS Service is a **ClusterIP by default** — directly useful to **in-cluster** consumers (pods, VMs). To expose it to **external** clients, set `spec.network.dnsService.type: LoadBalancer` and put your LB's **annotations** (e.g. MetalLB `metallb.io/address-pool` or `metallb.io/loadBalancerIPs`) in `spec.network.dnsService.annotations`. A LoadBalancer Service keeps a ClusterIP, so internal use is never broken.
:::

## NTP: the same logic

The DC also serves the domain's time (signed MS-SNTP, required by Kerberos). The operator creates, the same way, a **`<domain>-ntp`** Service (123/UDP) that spreads NTP across **all ready DCs** — same settings as DNS via `spec.network.ntpService` (**ClusterIP by default**, **LoadBalancer optional** with annotations). Since NTP is stateless and every DC can sign the response (replicated machine keys), any ready DC answers. A domain-joined machine gets its time via the domain; this VIP mainly serves **non-joined** clients and gives a single time IP, with no single point of failure. Pointing at a single DC stays possible (the per-DC Service keeps 123).

## Networked storage for controller mobility

A **`local-path` volume is bound to its node**: if the node dies, the DC's pod **cannot migrate** — its data is stranded on the dead node. You therefore need **networked storage**, not tied to the node's local disk (via `spec.storage.storageClassName`). Use a **networked block volume** — attached to the node then formatted, so the DC sees an ordinary filesystem (**AWS EBS CSI**, **Ceph RBD**, **Longhorn**…); on node death it **detaches and reattaches** elsewhere. The data is then **not stranded on the dead node**: the pod reschedules elsewhere **with its volume**. A DC writes its own volume alone, so `ReadWriteOnce` is enough.

:::caution
Do **not** back a DC (or file-server) volume with a **shared or distributed filesystem** — CephFS, NFS, any `ReadWriteMany` class. Samba's `sam.ldb` / TDB databases rely on `fcntl`/`mmap` locking that these filesystems do not honour reliably, which corrupts the directory. Networked **block** storage only.
:::

## Automatic recovery on node loss — remediation

On node loss, Kubernetes does **not** detach volumes and does **not** evict pods on its own: it waits for the **`node.kubernetes.io/out-of-service`** taint (the *Non-graceful node shutdown* feature). Without it the DC's pod stays stuck and its networked volume is never released.

So deploy a **node-remediation operator**, for example **[medik8s](https://www.medik8s.io/)** (NodeHealthCheck + Self-Node-Remediation): it **detects** the failed node, **applies the `out-of-service` taint**, **evicts** the pods and **removes the volume attachments** — after which a DC on networked storage reschedules and recovers on its own.

:::note[medik8s Helm chart]
medik8s is maintained by Red Hat but without an official Helm chart. A maintained Helm chart is available in **[`naval-group/kubevirt-stack-charts`](https://github.com/naval-group/kubevirt-stack-charts)**.
:::

## In short

| Failure | What protects |
|---|---|
| One DC unavailable (process, drain) | several DCs + `PodDisruptionBudget`; the client fails over via the SRV records |
| **Client DNS** (a single DC-DNS) | the **domain DNS Service** (multi-DC VIP, automatic) |
| **Client NTP** (a single time source) | the **domain NTP Service** (multi-DC VIP, signed MS-SNTP) |
| **Loss of a DC's node** | **networked storage** (mobile volume) **+ remediation** (the `out-of-service` taint via medik8s) |
