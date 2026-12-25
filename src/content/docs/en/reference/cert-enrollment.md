---
title: "Certificate enrollment (SambaCertEnrollment)"
---

`SambaCertEnrollment` exposes the Windows certificate enrollment Web Services — **CEP** (MS-XCEP) and **CES** (MS-WSTEP) — in front of an **existing OpenBao/Vault CA**. It replaces AD CS **autoenrollment**. The operator references OpenBao; it does not deploy it and does not hold the CA key.

## OpenBao prerequisites: PKI engine + CEL role

On the OpenBao side (outside CNDS): a **PKI** engine mounted with a CA. Issuance goes through a **CEL role** (`cel/roles/<role>`, OpenBao ≥ 2.3.1), not a classic `roles/` role.

Windows machine autoenrollment submits a CSR **without a subject** (the template does not have the *enrollee-supplies-subject* bit), and the issued certificate must carry the **certificate-template** extension (OID `1.3.6.1.4.1.311.21.7`) — otherwise Windows re-enrolls on every GPO cycle. A CEL role names the certificate from the authenticated identity and adds this extension; a classic `sign/` role can do neither.

The operator provisions the CEL role automatically when `spec.openbao.provisionTokenSecretRef` is supplied: an init-container creates or updates it from a template (subject from the authenticated Kerberos identity, KeyUsage, EKU, validity, template extension). Without this token, create the role yourself (`cel/roles/<role>`).

## Token permissions

Two to three tokens, with separate privileges.

**Signing token** (`spec.openbao.tokenSecretRef`) — mounted in the enrollment server at runtime. It can only **sign**:

```hcl
# One path per role used in spec.templates[].role (least privilege):
path "pki/cel/sign/server" { capabilities = ["update"] }
path "pki/cel/sign/user"   { capabilities = ["update"] }
```

:::caution[One path per role, aligned with the templates]
The runtime token can sign **only** the roles listed. Adding a template (`spec.templates`) with a new role without adding its `cel/sign/<role>` here makes the signing fail with **`403 permission denied`**. Keep this policy aligned with the `role`s of `spec.templates`. A `cel/sign/*` wildcard would avoid it but broadens the privilege: to be banned.
:::

**Provisioning token** (`spec.openbao.provisionTokenSecretRef`, optional) — mounted **only** in the provisioning init-container, which creates the CEL roles then stops:

```hcl
path "pki/cel/roles/*" { capabilities = ["create", "update"] }
```

Nothing else is needed:

- **No** `issue`: CNDS signs a CSR supplied by the client (`cel/sign`), it never generates the key on the server side.
- **No** `pki/cert/ca` read: OpenBao's CA endpoint is public (unauthenticated); the operator fetches the CA to publish it without a token.
- **No** access to `config`, `root`, or any other mount.

**Revocation token** (`spec.openbao.revokeTokenSecretRef`, optional) — mounted **only** in the Job that a [`SambaCertRevocation`](#revoke-a-certificate) triggers:

```hcl
path "pki/revoke"     { capabilities = ["update"] }
path "pki/crl/rotate" { capabilities = ["read"] }
```

The `read` right on `crl/rotate` publishes the revocation immediately: with `auto_rebuild=true`, OpenBao only rebuilds the CRL periodically, so the Job forces a `crl/rotate` right after the revocation. Needed only if you revoke via `SambaCertRevocation`.

Create the tokens:

```bash
bao policy write samba-ces-sign ./sign.hcl && bao policy write samba-ces-prov ./prov.hcl
bao token create -policy=samba-ces-sign -period=768h -field=token \
  | kubectl -n <ns> create secret generic ces-bao --from-literal=token=/dev/stdin
bao token create -policy=samba-ces-prov -period=768h -field=token \
  | kubectl -n <ns> create secret generic ces-bao-prov --from-literal=token=/dev/stdin
```

The runtime token can only sign: even if it leaks, it can neither rewrite the issuance rules nor read the CA key. The provisioning token is never present in the container that serves traffic. The revocation token only lives for the duration of a Job. The operator reads none of them — the kubelet mounts them.

:::danger[A token that signs a logon role equals a Domain Admin]
The identity binding (CN, UPN, SID) is done by the enrollment **server** from the authenticated Kerberos, not by the CEL role, which signs the CSR as-is. Anyone holding a token able to sign a *logon* role (`cel/sign/<role>` with scope `logon`/`logonsid`) can, by calling OpenBao directly, forge a logon certificate for **any identity, including Administrator**. Rules:

- One token per role, as narrow as possible. Never group a logon role with others.
- The KDC enrollment token (`pkinit.caIssuance.tokenSecretRef`) must be **separate** and scoped to `cel/sign/kdc` alone; conversely, `kdc` must not appear in the runtime token.
- Give the logon template a **dedicated issuer** (`templates[].issuerRef`) and publish **only** this CA into NTAuth. The KDC anchors then trust only it: a certificate signed by any other CA is rejected at PKINIT regardless of its SID.
- Revocation does not cut off logon: the KDC does not check the CRL at PKINIT. The immediate kill-switch for a compromised identity is **disabling the account**.
:::

In `bao`, the two dedicated credentials these rules require — the KDC enrollment token and the logon issuer:

```hcl
# kdc.hcl — KDC enrollment token, scoped to cel/sign/kdc ONLY (never in the runtime token)
path "pki/cel/sign/kdc" { capabilities = ["update"] }
```

```bash
bao policy write samba-kdc-sign ./kdc.hcl
bao token create -policy=samba-kdc-sign -period=768h -field=token \
  | kubectl -n <ns> create secret generic kdc-bao --from-literal=token=/dev/stdin
# → SambaDomain.spec.pkinit.caIssuance.tokenSecretRef: { name: kdc-bao }

# Dedicated logon issuer, generated in the PKI mount and published ALONE in NTAuth:
bao write pki/root/rotate/internal common_name="CORP Logon CA" issuer_name=logon
# → SambaCertEnrollment: templates[].issuerRef: logon   (scope logon/logonsid)
# → SambaTrustedCA (ntAuth: true) publishing ONLY this CA
```

### Kubernetes authentication (no static token)

Rather than a static signing token in the enrollment server, set `spec.openbao.kubernetesAuth`: the runtime authenticates to OpenBao with its ServiceAccount (Kubernetes auth method) and obtains a token valid for a few minutes that it renews. The only credential in the pod is then the ServiceAccount JWT, and `tokenSecretRef` becomes unnecessary for the runtime.

```yaml
openbao:
  kubernetesAuth:  # default path: kubernetes
    role: samba-ces-runtime
    serviceAccountName: corp-ces-enroll
    audience: openbao
```

Give a **dedicated** audience (here `openbao`, to be set on the OpenBao role too): the projected ServiceAccount token is then rejected by the Kubernetes API; if it leaks, it is only good for the OpenBao login. Give the ServiceAccount no RBAC.

On the OpenBao side: `bao auth enable kubernetes`, its configuration (host/CA, reviewer with `system:auth-delegator`), then a role binding the ServiceAccount to the sign-only policy with a short TTL:

```bash
bao write auth/kubernetes/role/samba-ces-runtime \
  bound_service_account_names=corp-ces-enroll bound_service_account_namespaces=<ns> \
  token_policies=samba-ces-runtime ttl=10m
```

### Auditing signatures

Enable OpenBao audit: each signature logs the token identity and the issued serial. With `kubernetesAuth`, legitimate logon signatures all carry the identity of the enrollment server's ServiceAccount. An audit entry `request.path = <mount>/cel/sign/<logon role>` whose identity differs from that of the enrollment server signals a signature outside the server — a direct use of the token: to alert on. The server also emits, for each logon certificate, a line `ces SECURITY issued-logon-cert … serial=…` that serves as correlation by serial.

## Example

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaCertEnrollment
metadata:
  name: corp-enroll
  namespace: ad
spec:
  domainRef:
    name: corp
  openbao:
    address: http://openbao-internal.openbao.svc:8200
    mount: pki
    tokenSecretRef:  # sign-only (cel/sign/<role>)
      name: ces-bao
      key: token
    provisionTokenSecretRef:  # optional: the operator creates the CEL roles
      name: ces-bao-prov
      key: token
  templates:
    - name: Machine  # scope: machine (default) — computer cert
      role: server
    - name: User  # scope: user — user cert (CN + UPN SAN)
      role: user
      scope: user
  auth: mtls                  # mtls (client cert) | kerberos (SPNEGO, machine autoenroll) | usernamePassword
  clientCASecretRef:  # required for mtls (verifies client certs)
    name: enroll-client-ca
  tls:  # server HTTPS cert (cert-manager)
    issuerRef:
      name: corp-ca
      kind: ClusterIssuer
  publishCA: true             # publishes the issuing CA into NTAuth/root (managed SambaTrustedCA)
  autoenroll: true            # lays down the autoenrollment GPO (managed SambaGroupPolicy)
```

## `spec` fields

| Field | Default | Description |
| --- | --- | --- |
| `domainRef` | required | Attachment domain (realm, DNS). |
| `openbao.address` / `.mount` | required | OpenBao/Vault and the PKI mount (`pki`). |
| `openbao.tokenSecretRef` | required | **Sign-only** token mounted at runtime (`cel/sign/<role>`). |
| `openbao.provisionTokenSecretRef` | — | Token for provisioning the CEL roles, mounted only in the init. |
| `openbao.revokeTokenSecretRef` | — | **Revocation** token (`update` on `<mount>/revoke`), mounted only in the Job of a [`SambaCertRevocation`](#revoke-a-certificate). Required only to revoke. |
| `openbao.publicAddress` | — | OpenBao URL reachable by clients (LB), for the CDP (CRL) and the AIA/OCSP embedded in each certificate. The init also enables the CRL auto-rebuild. Without it, Windows deems the certificate "revocation unknown" and rejects the chain. See [Revocation](#revocation-crl). |
| `templates[]` | required | `name` (Windows template), `role` (CEL role `cel/sign/<role>`), `scope` (`machine` default \| `user` \| `logon` \| `logonsid`). |
| `auth` | `mtls` | Auth to the server: `mtls` (client certificate), `kerberos` (SPNEGO — the mode of Windows machine autoenrollment), `usernamePassword`. |
| `clientCASecretRef` / `clientCAKey` | — / `ca.crt` | CA validating the client certs in `mtls`. |
| `kerberos.hostname` / `.manageDNS` | — / `true` | For `auth: kerberos`: FQDN reached by clients and host of the SPN `HTTP/<hostname>`. The operator provisions the service account, the SPN, a keytab Secret and — unless `manageDNS: false` — the AD DNS record. |
| `tls.issuerRef` | required | cert-manager issuer of the server's HTTPS certificate. |
| `serviceType` | `ClusterIP` | `ClusterIP`, `LoadBalancer` or `NodePort`. Windows members must reach the endpoint: expose it outside the cluster. |
| `publishCA` | `true` | Publishes the issuing CA into NTAuth/root via a managed [`SambaTrustedCA`](/en/reference/trustedca/). `false` to not publish it. |
| `autoenroll` | `true` | Lays down the **machine** autoenrollment GPO via a managed [`SambaGroupPolicy`](/en/reference/grouppolicy/), linked to the domain root. `false` to not lay it down. |
| `certValiditySeconds` | `0` (= 30 d) | Lifetime of the issued certificates; drives both the CEP policy advertised to Windows and the CEL role. |
| `certRenewalSeconds` | — | Early renewal window (see [Renewal](#renewal)). |

## CEP TLS trust

The autoenrollment client reaches the CEP over **HTTPS**: it must trust the CA that signs the server's TLS certificate — the one of `spec.tls.issuerRef`, **distinct** from the OpenBao issuing CA published by `publishCA`. Publish that CA in the clients' root store (a [`SambaTrustedCA`](/en/reference/trustedca/) with `rootStore: true`); otherwise the client cannot connect and no certificate is issued, with no visible server-side error.

## Status

| Field | Description |
| --- | --- |
| `cepEndpoint` | URL of the CEP service (MS-XCEP) to register as a Windows PolicyServer. |
| `cesEndpoint` | URL of the CES service (MS-WSTEP) against which members enroll. |
| `caThumbprint` | SHA-256 of the published issuing CA (if `publishCA`). |
| `conditions` | `Ready` when the endpoint serves. |

With `spec.autoenroll`, the managed GPO points members to these URLs automatically.

## Templates: machine or user scope

`spec.templates[].scope` determines how the certificate is named and its usages:

| scope | Subject (CN) | SAN | EKU | For |
|---|---|---|---|---|
| `machine` | machine FQDN (`host.realm`) | DNS = FQDN | ServerAuth + ClientAuth | computers |
| `user` | sAMAccountName (`alice`) | UPN otherName (`alice@realm`) | ClientAuth only | users |
| `logon` | sAMAccountName | UPN otherName | ClientAuth + Smart Card Logon | certificate logon (without strong mapping) |
| `logonsid` | sAMAccountName | UPN otherName | ClientAuth + Smart Card Logon | PKINIT logon — additionally carries the account SID |

The server names the certificate from the client's authenticated Kerberos identity, never from the CSR (the autoenroll CSR is subjectless by design). For a `user`/`logon`/`logonsid` scope, it builds the UPN SAN (otherName `1.3.6.1.4.1.311.20.2.3`) from the ticket.

For `logonsid`, the server additionally stamps the account **SID** (extension `szOID-NTDS-CA-SECURITY-EXT`), drawn from the Kerberos ticket's PAC: this is the *strong certificate mapping* (KB5014754) that [PKINIT logon](/en/reference/pkinit/) requires. A machine account cannot obtain a user/logon/logonsid certificate, and vice versa.

When the WSTEP context does not carry the template, the server reads it from the CSR (extension `311.20.2` = name, or `311.21.7` = OID), failing which enrollment would fall back to the default role (machine).

## Revocation (CRL)

Windows checks the revocation of any logon certificate: if it cannot reach a CRL, it deems the chain "revocation unknown" (`CRYPT_E_NO_REVOCATION_CHECK`) and rejects it. CNDS wires both ends as soon as `openbao.publicAddress` is set:

- **CDP in each certificate.** The CEL roles embed a *cRLDistributionPoints* extension pointing to `<publicAddress>/v1/<mount>/crl`.
- **AIA / OCSP in each certificate.** The roles embed an *Authority Information Access* extension (`id-ad-ocsp`) pointing to `<publicAddress>/v1/<mount>/ocsp`: the client checks revocation with a one-off OCSP request instead of downloading the whole CRL. The responder reflects a revocation immediately.
- **Fresh CRL.** The init enables the CRL auto-rebuild (`config/crl auto_rebuild=true`): an OpenBao CRL expires after 72 h without regeneration, after which Windows rejects it as stale.

If the provisioning token does not have `<mount>/config/*`, the auto-rebuild is best-effort: the init logs a warning and continues (the CDP stays set; enable the auto-rebuild out of band). Grant `config/*` so that the operator manages it.

### Revoke a certificate

Declare a `SambaCertRevocation` that references the enrollment and the certificate's serial number:

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaCertRevocation
metadata:
  name: revoke-poste-vole
  namespace: ad
spec:
  enrollmentRef:  # the SambaCertEnrollment whose PKI issued the cert
    name: corp-enroll
  serialNumber: "3f:2a:1c:..."         # serial (colon-hex form, cf. `bao list <mount>/certs`)
  reason: "stolen laptop"                  # audit note (OpenBao takes no reason code)
```

The operator never talks to OpenBao itself: it launches a short Job (operator image, `--revoke` mode) with the revocation token mounted by the kubelet, which calls `<mount>/revoke`. OpenBao marks the certificate revoked and, thanks to the auto-rebuild, regenerates the CRL that clients see via the CDP already embedded. No step on the client side.

- **Prerequisites**: `spec.openbao.revokeTokenSecretRef` set on the `SambaCertEnrollment` (token with `update` on `<mount>/revoke`) and the auto-rebuild active.
- **Status**: `Ready=True` (reason `Revoked`) + `revocationTime` once revoked.
- **Permanent and immutable**: `enrollmentRef` and `serialNumber` are frozen at creation. The revocation is final on the CA side; deleting the `SambaCertRevocation` does not undo the revocation (it only erases the record). Re-revoking an already-revoked serial has no effect.

## Autoenrollment (GPO)

With `spec.autoenroll: true` (default), the operator creates a managed `SambaGroupPolicy` (`<name>-autoenroll`) linked to the domain root, whose registry content:

- enables machine autoenrollment (`...\Cryptography\AutoEnrollment\AEPolicy = 7`);
- registers this CEP endpoint as a Windows PolicyServer (`...\Cryptography\PolicyServers\{GUID}`: `URL`, `PolicyID`, `AuthFlags`, `Flags`). `AuthFlags` reflects `spec.auth` (ClientCertificate `0x8` for mtls, Kerberos `0x2`, UsernamePassword `0x4`).

Members pull the GPO (`gpupdate /force`) then enroll automatically. Set `spec.autoenroll: false` to not lay down the GPO.

`spec.autoenroll` lays down **machine** autoenrollment (HKLM). For **user** autoenrollment, add a USER class `SambaGroupPolicy` (same keys under HKCU: `AEPolicy = 7` + the `PolicyServer` `{GUID}`), linked to the root or to the users' OU; the user certificates then enroll at logon.

## Renewal

Renewal is handled by the Windows autoenrollment engine, via two distinct scheduled tasks (`\Microsoft\Windows\CertificateServicesClient\`):

| Task | Context | Triggers | Renews |
|---|---|---|---|
| **SystemTask** | SYSTEM | boot + periodic (~hourly) | machine certificates — without a session |
| **UserTask** | interactive session | logon + periodic + events | user certificates — while the user is logged in |

When the certificate reaches its renewal window — the earlier of 80% of its lifetime, or `spec.certRenewalSeconds` before expiry — the task re-issues a fresh certificate (same subject, new serial number) via the enrollment server, with no manual action. The server being stateless, a renewal follows exactly the same path as an issuance.

To force a renewal: `certreq -enroll -q -cert <thumbprint> <Template>` (signed with the existing certificate), or `certutil [-user] -pulse` to trigger the engine.

:::caution[Troubleshooting: `0x803d0005` / `KRB_AP_ERR_SKEW` at autoenrollment]
A failure `Access denied (0x803d0005 WS_E_ENDPOINT_ACCESS_DENIED)` with, on the server side, `SPNEGO validation error: … KRB_AP_ERR_SKEW` signals a Kerberos clock skew (> 5 min) between the member and the server. Set members and cluster nodes to the right time (the DC serves NTP, cf. [`SambaDomain`](/en/reference/sambadomain/)). A ticket obtained during a drift stays faulty after the clock is corrected: `klist purge` forces a fresh ticket. Synchronous issuance (`Get-Certificate`, `certreq … Renew`) passes as soon as the clock is right; asynchronous autoenrollment requires it to hold throughout the engine's cycle.
:::

## Verify

From a domain machine (using the controller as its DNS server and trusting the CEP TLS CA), trigger autoenrollment and check the issued certificate:

```powershell
gpupdate /force          # fetch the autoenrollment GPO
certutil -pulse          # trigger autoenrollment now
Get-ChildItem Cert:\LocalMachine\My | Format-List Subject, Issuer
# Subject = CN=<machine>.<realm> ; Issuer = the OpenBao PKI root CA
```

The machine certificate appears in `LocalMachine\My`, chained to the published OpenBao root CA. Autoenrollment renews automatically before expiry.

For a **user** certificate (`scope: user`/`logon`/`logonsid`), enrollment happens in the user's context. A direct request to the CEP endpoint:

```powershell
Get-Certificate -Template Logon `
  -Url https://ces.corp.example.org:8443/CEP/service.svc/CEP `
  -CertStoreLocation Cert:\CurrentUser\My
# Status = Issued ; the certificate (EKU Client Authentication + Smart Card Logon) lands in CurrentUser\My
```

The account must carry a `userPrincipalName` (it becomes the certificate's UPN SAN); the `logon`/`logonsid` templates add the *Smart Card Logon* EKU, and `logonsid` stamps the account SID — the prerequisite for [PKINIT logon](/en/reference/pkinit/).
