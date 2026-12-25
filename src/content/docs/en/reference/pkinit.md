---
title: "Certificate logon (PKINIT)"
---

`SambaDomain.spec.pkinit` enables **certificate logon** (PKINIT) on the domain controllers: a certificate issued by a trusted CA authenticates a user without a password. This is the foundation of smart-card logon and EAP-TLS.

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaDomain
metadata:
  name: corp
spec:
  realm: CORP.EXAMPLE.ORG
  management: Managed
  pkinit:
    enabled: true
    ekuChecking: scLogin                           # EKU required on the client cert: none | scLogin | kpClientAuth
    caIssuance:                                    # recommended (real clients)
      address: http://openbao.openbao.svc.cluster.local:8200
      mount: pki-samba
      role: kdc
      tokenSecretRef:  # DEDICATED token, scoped to cel/sign/kdc ONLY
        name: pki-sign-kdc
        key: token
      crlIssuers: [pki-samba]                      # (optional) PKI mounts whose CRL the KDC reads (PKINIT revocation)
```

:::danger[KDC token separate from the enrollment server's runtime token]
`caIssuance.tokenSecretRef` must be a **separate** token, scoped to `cel/sign/kdc` only — never the same secret as the `spec.openbao.tokenSecretRef` of [`SambaCertEnrollment`](/en/reference/cert-enrollment/). A token that signs a logon role is a Domain Admin equivalent; a token that signs `kdc` enables a rogue KDC. Keeping them separate prevents the enrollment pod from forging a KDC certificate and the DC from forging a logon certificate. See [Token permissions](/en/reference/cert-enrollment/#token-permissions).
:::

## How it works

Samba's KDC is **Heimdal**. The agent writes its PKINIT configuration into a `[kdc]` section of `krb5.conf` (`enable-pkinit`, `pkinit_identity`, `pkinit_anchors`, `pkinit_principal_in_certificate = yes`) — not the MIT-style `kdc.conf`, which Heimdal silently ignores.

- **KDC certificate (CA-signed, `caIssuance`).** A real client (Windows, MIT) validates the KDC certificate against the NTAuth CA; a self-signed certificate is rejected. With `caIssuance`, an init container of the DC pod enrolls the KDC certificate with the PKI (`cel/sign/<role>`) and drops it for the agent. The operator never reads the token (the kubelet mounts it); the agent holds no CA key.
- **Trust in client certificates.** It comes from the NTAuth store: publish the issuing CA with [`SambaTrustedCA`](/en/reference/trustedca/). The agent reads NTAuth at startup and configures the KDC anchors.
- **Strong mapping (KB5014754).** The client certificate must carry the account's SID (the `szOID-NTDS-CA-SECURITY-EXT` extension), otherwise the KDC refuses it ("certificate not allowed to impersonate principal"). The account must also have a `userPrincipalName` matching the certificate's UPN SAN.
- **`ekuChecking` — which EKU the KDC requires on the client certificate** (MIT `pkinit_eku_checking`): `none` (default, kept for existing domains: accepts any certificate from a published CA carrying a UPN — permissive); `scLogin` requires the **Microsoft Smart Card Logon** EKU (the logon template); `kpClientAuth` requires `id-pkinit-KPClientAuth`. Hardening this field rejects every certificate lacking the required EKU at once → only tighten it once the logon template is issued.
- **`caIssuance.crlIssuers`** (optional): the OpenBao PKI mounts whose **CRL** the KDC reads to check client-certificate revocation at PKINIT. Empty = no revocation check (the KDC accepts a certificate as long as it chains to NTAuth).

Without `caIssuance`, the agent self-signs the KDC certificate. Such a certificate does not chain to NTAuth: only a client that anchors this certificate directly works (`kinit -X X509_anchors=FILE:kdc.crt`). Reserved for development; for real clients, use `caIssuance`.

:::caution[Address reachable by the DC pod]
The DC pod runs with `dnsPolicy: None` and an AD search domain: `caIssuance.address` must be an **FQDN** (`…svc.cluster.local`), not the short `.svc` name.
:::

:::caution[CA change: restart the DC pod]
The KDC's trust anchors are built at DC startup. After publishing or removing a `SambaTrustedCA`, restart the DC pod (one at a time).
:::

## Client certificates (logon)

Issue logon certificates through [enrollment (`SambaCertEnrollment`)](/en/reference/cert-enrollment/) with a `logonsid` scope template: it carries `clientAuth` + Smart Card Logon, and the server stamps into it the SID taken from the caller's Kerberos PAC (the strong mapping), without you having to supply it.

```yaml
kind: SambaCertEnrollment
spec:
  templates:
    - name: Logon  # PKINIT logon cert (UPN + SID)
      role: logon
      scope: logonsid
```

The private key can live on a **YubiKey (PIV)** or a smart card — PKINIT is the protocol of smart-card logon.

## Verify (Linux client)

```
kinit -X X509_user_identity=FILE:user.crt,user.key \
      -X X509_anchors=FILE:client-ca.crt \
      alice@CORP.EXAMPLE.ORG
klist   # → krbtgt/CORP.EXAMPLE.ORG: TGT obtained by certificate, without a password
```

Hardware token: `kinit -X X509_user_identity='PKCS11:/usr/lib/opensc-pkcs11.so' alice@CORP.EXAMPLE.ORG` (prompts for the PIN; the key never leaves the hardware).
