---
title: "SambaRadius (RADIUS / EAP-TLS)"
---

`SambaRadius` deploys a **FreeRADIUS** server for network authentication (802.1X / VPN) over **EAP-TLS**: clients present a certificate issued by a trusted CA. EAP-TLS requires neither a domain join, nor winbind, nor credentials in the pod, and it does not use NTLM (compatible with the Hardened profile).

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaRadius
metadata:
  name: radius
  namespace: ad
spec:
  domainRef:
    name: corp
  tls:
    issuerRef:  # server cert (cert-manager / Vault / OpenBao)
      name: corp-ca
      kind: Issuer
  clientCASecretRef:  # CA that validates client certs (ca.crt key)
    name: client-ca
  clients:
    - name: switch-1
      subnet: 10.0.0.0/24
      secretRef:
        name: nas-switch-1
  serviceType: LoadBalancer                    # expose to external NAS
```

## Fields

| Field | Description |
| --- | --- |
| `domainRef` | Attachment domain (realm context). |
| `tls.issuerRef` | cert-manager Issuer that signs the EAP server certificate. |
| `hibernation` | `true` scales the Deployment to **zero replicas** (Service and config kept); dropping the field brings it back. See [Hibernation](/en/lifecycle/#hibernation). |
| `clientCASecretRef` / `clientCAKey` | Secret holding the CA that validates client certificates (`ca.crt` key by default). Publish this same CA with [`SambaTrustedCA`](/en/reference/trustedca/) so the directory trusts it. |
| `clients[]` | Authorized NAS: `name`, `subnet` (IP/CIDR), `secretRef` (shared secret, `secret` key). |
| `serviceType` | `ClusterIP` (default), `LoadBalancer`, or `NodePort`. |
| `methods[]` | Enabled EAP methods. Defaults to `[eap-tls]`. Values: `eap-tls` (certificate, no join), `ttls-pap` (password validated by **Kerberos** inside the TLS tunnel — requires a join for the machine keytab, Hardened-compatible, without NTLM), `peap-mschapv2` (password validated by **NTLM** — requires a join and raises `SecurityProfileWeakened`; discouraged, see below). |
| `join` | Join credentials (required as soon as a password method is enabled: the server needs a machine keytab): `secretRef`, `usernameKey` (defaults to `Administrator`), `passwordKey` (defaults to `password`). |
| `scheduling` | RADIUS pod placement (optional): `nodeSelector`, `affinity`, `tolerations`, `priorityClassName`. |

The NAS shared secrets and the join credentials are mounted into the pod, which assembles its configuration locally. The operator never reads them.

### Example — password via Kerberos (EAP-TTLS/PAP)

```yaml
spec:
  domainRef:
    name: corp
  tls:
    issuerRef:
      name: corp-ca
      kind: Issuer
  methods: [eap-tls, ttls-pap]              # cert OR password
  join:
    secretRef:  # one-shot join → machine keytab
      name: radius-join
  clients:
    - name: wifi-ap
      subnet: 10.0.1.0/24
      secretRef:
        name: nas-wifi
  serviceType: LoadBalancer
```

## Status

`endpoint` (service address, port 1812/udp), `conditions` (`Ready`).

Client certificates are issued by an external CA (Vault/OpenBao through cert-manager), as for [PKINIT](/en/reference/pkinit/): the same CA serves both certificate logon and EAP-TLS.

## Verify

The RADIUS image ships `eapol_test` (wpa_supplicant), which replays the EAP exchange of an 802.1X authenticator. Write a client configuration, then run `eapol_test` against the service address (`status.endpoint`) with the shared secret of a declared client.

### EAP-TLS

The client presents a certificate that chains to the CA in `clientCASecretRef`, and validates the server certificate with the domain CA:

```ini
network={
    key_mgmt=IEEE8021X
    eap=TLS
    identity="alice"
    ca_cert="/path/server-ca.pem"
    client_cert="/path/client.crt"
    private_key="/path/client.key"
}
```

```bash
eapol_test -c eap-tls.conf -a <endpoint> -p 1812 -s <shared-secret>
```

The output ends with `Access-Accept` then `SUCCESS`: the server accepted the certificate, with no join and no NTLM.

### EAP-TTLS/PAP

The client sends a domain user's password inside the TLS tunnel; the server validates it through Kerberos.

```ini
network={
    key_mgmt=IEEE8021X
    eap=TTLS
    anonymous_identity="anon"
    identity="alice"
    password="…"
    phase2="auth=PAP"
    ca_cert="/path/server-ca.pem"
}
```

A valid password yields `Access-Accept`; a wrong password, `Access-Reject`.

## Hardening

The pod runs non-root (user `radiusd`, uid 95), with all capabilities dropped and a read-only root filesystem; the configuration is copied into an `emptyDir` volume (`/run`).

## PEAP-MSCHAPv2 — available but discouraged

`peap-mschapv2` exists in `methods[]` for NAS and clients that can do nothing else, but it validates the password through **NTLM**: enabling it raises the `SecurityProfileWeakened` condition on the domain. Prefer `ttls-pap` (password validated by Kerberos inside the TLS tunnel), which covers the same password-authentication need without NTLM and without weakening the hardening.
