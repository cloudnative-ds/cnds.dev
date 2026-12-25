---
title: "Domain DNS"
---

This page covers DNS on the client side: which DNS server to give your machines, and the forwarders. To add a record to the AD zone, use the [`SambaDNSRecord`](/en/reference/dnsrecord/) object.

## Overview

The AD zone (`corp.example.org` for a `CORP.EXAMPLE.ORG` realm) is served by Samba's internal DNS. Its records live in the directory and replicate with it. The machines and servers that join the domain register their own name there, through secure dynamic update (GSS-TSIG).

The operator never changes the cluster's DNS. As in a classic AD, **clients use the DC's IP as their DNS server**. The DC answers for the AD zone and forwards the rest to `spec.dns.forwarders`.

| Client | DNS server to configure |
| --- | --- |
| Machine or server outside the cluster | DC LoadBalancer IP, read from `status.domainControllers[].address` |
| Cluster pod that is a domain member | `dnsPolicy: None` and `dnsConfig.nameservers` copied from `status.dns.nameservers` |

Choose a realm that is a subdomain of a domain you control (`corp.example.org`), never an invented TLD.

## Pin the DC IP

The address registered in the AD zone is that of the DC's Service. It must stay stable, since the machines carry it as DNS. Pin it with the annotations of your LoadBalancer implementation. The operator copies them as-is and interprets none of them.

Creating the address pool and the announcement (L2, BGP) remains your responsibility.

```yaml
spec:
  network:
    dcAddressing: LoadBalancer
    dcService:
      # loadBalancerClass: io.cilium/l2-announcer   # optional
      annotations: {}          # applied to each DC's Service
    dcServiceOverrides:        # per DC, take precedence over dcService
      - ordinal: 0
        annotations:
          lbipam.cilium.io/ips: 192.168.0.210
```

Common annotations:

| Implementation | Annotation for a fixed IP | Pool selection |
| --- | --- | --- |
| Cilium LB IPAM | `lbipam.cilium.io/ips: <ip>` | the `CiliumLoadBalancerIPPool` selector on the Service labels (`dcService.labels`) |
| MetalLB ≥ 0.14 | `metallb.io/loadBalancerIPs: <ip>` | `metallb.io/address-pool: <pool>` |
| MetalLB < 0.14 | `metallb.universe.tf/loadBalancerIPs: <ip>` | `metallb.universe.tf/address-pool: <pool>` |
| kube-vip | `kube-vip.io/loadbalancerIPs: <ip>` | — |

If the IP changes despite this (Service recreated without an annotation), the operator updates the DC's A records. The machines, however, keep the old IP in DNS.

## Option: forwarding from your cluster's CoreDNS

If you want all pods to resolve the AD zone without `dnsConfig`, add a conditional forward to the cluster's CoreDNS yourself. The operator does not do it. The up-to-date block is published in `status.dns.coreDNSStub`:

```
kubectl get sambadomain corp -o jsonpath='{.status.dns.coreDNSStub}'
```

```
corp.example.org:53 {
    errors
    cache 30
    forward . 192.168.0.210
}
```

Where to add it, by distribution:

- **RKE2**: `HelmChartConfig` for the `rke2-coredns` chart, `servers` value (add a server for the zone).
- **k3s**: `coredns-custom` ConfigMap in `kube-system`, key `<name>.server`.
- **Vanilla CoreDNS**: `coredns` ConfigMap in `kube-system`, block added to the `Corefile`.

This block is a **forward**, not a copy of the zone: the machines' dynamic updates still go to the DC.

## Option: external DNS (external-dns, k8s_gateway)

The labels and annotations of `dcService` let you publish the DCs' hostname in an external DNS. This does not delegate the AD zone itself. Delegation (NS + glue in the parent zone) is only possible with a provider that manages NS records. The CoreDNS `etcd` plugin, the external-dns `coredns` provider and k8s_gateway do not allow it. Failing that, use a conditional forward in your machines' resolver, or point them directly at the DC.
