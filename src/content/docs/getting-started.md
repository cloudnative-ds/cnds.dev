---
title: "Quick start"
---

This guide deploys a single-controller Active Directory domain, verifies that it authenticates with Kerberos, then joins a workstation to it. Allow about ten minutes.

## Goals

- Install the CNDS operator.
- Provision a `CORP.EXAMPLE.ORG` domain served by one controller.
- Obtain a Kerberos ticket and list a share, to confirm that the domain responds.

## Prerequisites

- A Kubernetes cluster ≥ 1.30 and `kubectl` configured.
- [cert-manager](https://cert-manager.io/docs/installation/) installed: the controller serves LDAPS with a certificate it issues.
- A LoadBalancer (Cilium, MetalLB, kube-vip…) and its address pool, to give the controller a stable IP.
- The CNDS images reachable from the cluster — they are public on `ghcr.io/cloudnative-ds/cnds/*` (see [installation](/install/)).

## 1. Install the operator

The domain controller runs as root inside its container (with a small, explicit Linux capability
set — see the [security model](/security/)), so its namespace must admit it under Pod Security
Admission. Create the domain namespace and label it `privileged`:

```bash
kubectl create namespace ad
kubectl label namespace ad pod-security.kubernetes.io/enforce=privileged
```

Install the signed Helm chart from GHCR and wait for the operator to be ready:

```bash
helm install cnds oci://ghcr.io/cloudnative-ds/cnds/cnds --version 0.1.0 \
  -n cnds-system --create-namespace \
  --set watchNamespaces='{ad}'

kubectl -n cnds-system rollout status deploy/cnds-controller-manager
```

```
deployment "cnds-controller-manager" successfully rolled out
```

The operator acts only in the namespaces of `watchNamespaces` — here `ad`. The [installation](/install/) page details all the chart values.

## 2. Create a certificate issuer

The controller needs a cert-manager `Issuer` (or `ClusterIssuer`) for its LDAPS certificate. Any one works; this example creates a namespace-internal CA:

```yaml
apiVersion: cert-manager.io/v1
kind: Issuer
metadata:
  name: selfsigned
  namespace: ad
spec:
  selfSigned: {}
---
apiVersion: cert-manager.io/v1
kind: Certificate
metadata:
  name: corp-ca
  namespace: ad
spec:
  isCA: true
  commonName: Corp CA
  secretName: corp-ca
  privateKey:
    algorithm: ECDSA
    size: 256
  issuerRef:
    name: selfsigned
    kind: Issuer
---
apiVersion: cert-manager.io/v1
kind: Issuer
metadata:
  name: corp-ca
  namespace: ad
spec:
  ca:
    secretName: corp-ca
```

## 3. Create the domain

Declare the domain. The `realm` is its DNS name; the Service annotation fixes the controller's IP — adapt it to your LoadBalancer (here Cilium), as detailed in [Domain DNS](/dns/).

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaDomain
metadata:
  name: corp
  namespace: ad
spec:
  realm: CORP.EXAMPLE.ORG
  netbiosName: CORP
  tls:
    issuerRef:
      name: corp-ca
      kind: Issuer
  network:
    dcServiceOverrides:
      - ordinal: 0
        annotations:
          lbipam.cilium.io/ips: 192.168.0.210
```

Apply it and wait for it to be ready:

```bash
kubectl -n ad apply -f corp.yaml
kubectl -n ad wait sambadomain/corp --for=condition=Ready --timeout=5m
kubectl -n ad get sambadomain corp
```

```
NAME   REALM            READY   ADDRESS         AGE
corp   CORP.EXAMPLE.ORG   True    192.168.0.210   2m
```

`READY` turns `True` when the controller serves the domain — allow a few minutes at first start, the time it takes to provision. The operator has generated the `Administrator` account password in the `corp-admin` Secret:

```bash
kubectl -n ad get secret corp-admin -o jsonpath='{.data.password}' | base64 -d
```

## 4. Verify the domain

From a machine that uses the controller as its DNS server, request a Kerberos ticket and list a share. First declare the controller's address (`192.168.0.210`) as the machine's DNS server: it resolves the AD zone and relays the rest.

```bash
dig +short _ldap._tcp.corp.example.org SRV
kinit Administrator@CORP.EXAMPLE.ORG
smbclient -L dc-0.corp.example.org --use-kerberos=required
```

```
0 100 389 dc-0.corp.example.org.
```

`dig` returns the controller's service record, `kinit` grants a ticket without error, and `smbclient` displays the list of shares: Kerberos authentication works.

## 5. Join workstations

- **Windows** — see [Join a Windows workstation](/join-windows/). The workstation uses the controller as its DNS server, then registers its own name in the domain zone.
- **Linux** — `realm join corp.example.org` (sssd/adcli).

## What's next

This domain starts in `Detached` mode (the default): the operator manages the controller but does not write to the directory. To declare users, groups, OUs and DNS as Kubernetes resources, **create the domain with `management: Managed`**. Switching `Detached → Managed` is not allowed: only `Managed → Detached` is (you can lock a domain down once it is ready, but directory-write rights are never silently granted to a live domain).

- [Management modes](/modes-de-gestion/) — what `Detached` and `Managed` allow.
- [Directory objects](/reference/directory/) — users, groups, OUs, DNS.
- [Domain DNS](/dns/) — fix the IP, forward from CoreDNS, expose an external DNS.
- [Lifecycle & upgrades](/lifecycle/) — several controllers, version upgrades, teardown.
- [Security model](/security/) — the operator's powers, the hardened profile, the admin password.
