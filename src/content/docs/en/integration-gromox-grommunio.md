---
title: "Groupware (Gromox / Grommunio) on CNDS"
---

:::note[Third-party component]
Gromox and Grommunio are **third-party** software (Exchange-class groupware), not shipped or maintained by CNDS. This page describes how to **integrate** them with a CNDS domain: authentication and directory through the [federation gateway](/en/reference/federation/), and S/MIME through the [CNDS PKI](/en/reference/cert-enrollment/). `Microsoft`, `Exchange` and `Outlook` are trademarks of Microsoft; see the [intellectual property and licenses](/en/legal/) page.
:::

Gromox is a mail/calendar engine speaking MAPI/HTTP, EWS, ActiveSync, IMAP/POP3 and CalDAV/CardDAV; Grommunio adds the webmail and administration. Integrated with CNDS, it **authenticates its users and takes its directory from Samba AD** — no NTLM, no AD credentials stored in the groupware — and can issue and consume **S/MIME** certificates from CNDS autoenrollment.

## Architecture

A CNDS domain is hardened (NTLM disabled), so a groupware cannot bind directly to the DC with a simple bind. Integration goes through the **federation gateway** (`SambaFederation`), which exposes an LDAPS endpoint and translates user binds into **Kerberos AS-REQ** against the DC:

![Architecture: client → Gromox/Grommunio → federation gateway (LDAP then Kerberos AS-REQ) → CNDS Samba AD.](/assets/integration-gromox-grommunio-en.svg)

Users sign in with their **AD password**; the groupware holds no AD credentials.

## Authentication and directory

These are **Gromox / Grommunio configuration files**: they live on the groupware side, **not** in the CNDS `values.yaml`. CNDS only provides the entry point: the LDAPS endpoint of the [federation gateway](/en/reference/federation/) and a *bind* account to fill in.

The four values to fill in:

| Value | What it is |
|---|---|
| `<gateway>` | Service name of the `SambaFederation` gateway, e.g. `corp-fedgw.ad.svc.cluster.local`, port **3389** (LDAPS) |
| `<bind-dn>` and `<bind-pass>` | the gateway's *bind* account (specific to the gateway, it is **not** an AD account) |
| `<users-base>` | the DN where **your** users live — an OU or a container **below** the domain root, your choice (e.g. `OU=Staff,DC=example,DC=org` or `CN=Users,DC=example,DC=org`). Do **not** point at the bare domain root (see [Known limitations](#known-limitations)) |
| `<gateway-ca>` | the CA that signs the gateway's LDAPS certificate, for TLS trust |

### The files

`ldap_adaptor.cfg` points Gromox authentication (`authmgr` + `ldap_adaptor`) at the gateway, not the DC:

```ini
ldap_host=ldaps://<gateway>:3389
ldap_start_tls=false
ldap_bind_user=<bind-dn>
ldap_bind_pass=<bind-pass>
ldap_search_base=<users-base>
ldap_mail_attr=mail
ldap_object_id=objectGUID
```

In addition: `auth_backend_selection=ldap` in `gromox.cfg` (switches auth to LDAP), and TLS trust of the gateway's LDAPS certificate (`TLS_CACERT <gateway-ca>` in `/etc/openldap/ldap.conf`, or the CA in the system store).

### Apply them via the grommunio chart

The grommunio chart exposes the `core.extraVolumes` / `core.extraVolumeMounts` and `extraObjects` hooks. So mount these files from a **ConfigMap**, in the chart's `values.yaml` — declarative and reproducible, without editing the container:

```yaml
# grommunio chart values.yaml
core:
  extraVolumes:
    - name: gromox-cnds
      configMap:
        name: gromox-cnds-auth
  extraVolumeMounts:
    - name: gromox-cnds
      mountPath: /etc/gromox/ldap_adaptor.cfg
      subPath: ldap_adaptor.cfg
      readOnly: true
    - name: gromox-cnds                                          # S/MIME plugin (see S/MIME section)
      mountPath: /usr/share/grommunio-web/plugins/smime/config.php
      subPath: smime-config.php
      readOnly: true

extraObjects:                        # the ConfigMap, created in the same release
  - apiVersion: v1
    kind: ConfigMap
    metadata:
      name: gromox-cnds-auth
    data:
      ldap_adaptor.cfg: |
        ldap_host=ldaps://<gateway>:3389
        ldap_start_tls=false
        ldap_bind_user=<bind-dn>
        ldap_bind_pass=<bind-pass>
        ldap_search_base=<users-base>
        ldap_mail_attr=mail
        ldap_object_id=objectGUID
      smime-config.php: |
        <?php
        define('PLUGIN_SMIME_LDAP_URI', 'ldaps://<gateway>:3389');
        define('PLUGIN_SMIME_LDAP_BASE_DN', '<users-base>');
        define('PLUGIN_SMIME_LDAP_BIND_DN', '<bind-dn>');
        define('PLUGIN_SMIME_LDAP_BIND_PASSWORD', '<bind-pass>');
```

:::note[What to know about this mount]
- A `subPath` mount **does not hot-reload**: restart the `core` pod after a ConfigMap change.
- `ldap_adaptor.cfg` and `config.php` are fully yours, hence a clean overlay. `auth_backend_selection`, however, lives in `gromox.cfg`, a file grommunio already owns: mount the full file or set it once, because a `subPath` overlay would **replace** all of `gromox.cfg`.
- `<bind-pass>` is a password: prefer a Secret (mounted the same way) over a plaintext ConfigMap in production.
:::

Finally, each mailbox must be **linked to its AD object** through its `externid` (= the user's `objectGUID`). A mailbox with an empty `externid` authenticates locally (Gromox password); a mailbox with `externid` set authenticates over LDAP through the gateway, hence with the AD password. Normally `grommunio-admin ldap downsync` creates the mailbox **and** sets `externid` (see [Known limitations](#known-limitations)).

## S/MIME

End-to-end S/MIME (signing and encryption) rests on three CNDS building blocks, plus the Grommunio S/MIME plugin configuration.

![S/MIME lifecycle: issuance (CEP/CES) → publication of the public certificate into userCertificate → discovery through the gateway and encryption.](/assets/smime-gromox-grommunio-en.svg)

### 1. Issue S/MIME certificates (scope `smime`)

Add a **`smime` scope** template to your [`SambaCertEnrollment`](/en/reference/cert-enrollment/). This scope produces a user certificate fit for email:

- **`emailProtection`** EKU (Secure Email) — so clients treat it as a mail certificate;
- **`rfc822Name`** SAN (the email address) — so clients map it to the mailbox;
- `KeyUsage` **`digitalSignature` + `keyEncipherment`** — to sign **and** decrypt.

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaCertEnrollment
metadata:
  name: corp-enroll
  namespace: ad
spec:
  domainRef:
    name: corp
  auth: kerberos
  autoenroll: true
  publishUserCertificate: true          # publishes S/MIME certs into userCertificate (step 2)
  openbao:
    address: http://openbao.openbao.svc:8200
    mount: pki
    tokenSecretRef:                      # signing (cel/sign)
      name: ces-bao
      key: token
    provisionTokenSecretRef:             # creates the CEL role
      name: ces-bao-prov
      key: token
    publishTokenSecretRef:               # read-only (list certs) for publication
      name: ces-bao-read
      key: token
  templates:
    - name: SMIME
      role: smime
      scope: smime
  kerberos:
    hostname: corp-enroll.corp.cnds.test
    manageDNS: true
  tls:
    issuerRef:
      name: corp-ca
      kind: Issuer
```

`scope: smime` is **opt-in**: a bare `user` scope only issues a *Client Authentication* certificate. **Per-user** autoenrollment requires a USER-class GPO, which the operator lays down automatically when a user/smime template is present.

### 2. Publish certificates to the directory (`userCertificate`)

To encrypt *to* a recipient, their client needs that recipient's **public** certificate, published in their AD `userCertificate` attribute — exactly like the "publish to Active Directory" flag of an AD CS template.

`spec.publishUserCertificate: true` enables this: the in-DC agent reads the certificates issued in the OpenBao PKI (read-only, via `publishTokenSecretRef`), filters the S/MIME certificates, and writes each user's `userCertificate` through a local directory operation. No outbound bind, no client-side write.

:::note[Client-side publishing does not work]
Gromox does not implement the MAPI operation to publish a certificate to the GAL: Outlook's **"Publish to Global Address List"** button fails. That is exactly why CNDS publishes `userCertificate` **server-side** (agent). Do not use the Outlook button.
:::

### 3. Configure the Grommunio S/MIME plugin

- **CA trust**: place the CNDS root CA in the store the plugin uses to validate signatures (`/etc/ssl/certs`, via `update-ca-certificates`).
- **Recipient certificate lookup (LDAP)**: the plugin queries the gateway through the `define('PLUGIN_SMIME_LDAP_*', …)` entries of its `config.php`. That file is mounted with the same mechanism as authentication — the ConfigMap's `smime-config.php` key and the `extraVolumeMounts` to `.../plugins/smime/config.php` are already in the example in the [Authentication](#apply-them-via-the-grommunio-chart) section. It reuses the same `<gateway>` / `<users-base>` / `<bind-dn>` / `<bind-pass>`.
- **Encryption algorithm**: for interoperability with **Outlook classic**, use **AES-256-CBC** (see [Known limitations](#known-limitations)). It is set per user in the webmail (*Settings → S/MIME → Default encryption algorithm → AES-256-CBC (Legacy)*) and as the server default (`PLUGIN_SMIME_CIPHER_NAME=aes-256-cbc`).

## Validated

On a CNDS domain (AWS, real Windows 11), the following were proven end to end:

- **Authentication + directory**: Outlook classic (MAPI) and Grommunio webmail, two AD users, through the gateway.
- **Internal mail** client-to-client (Outlook ↔ webmail).
- **S/MIME signing**: signed mail validated in Outlook **and** in the webmail (chain up to the CNDS CA).
- **S/MIME encryption**, both ways: Outlook ↔ webmail, via the auto-published `userCertificate`.

## Known limitations

| Symptom | Cause | Measure |
|---|---|---|
| `grommunio-admin ldap downsync` fails (RecursionError / TypeError) | admin-api image bug | create the mailbox by hand and set `externid` directly; fix the image upstream |
| LDAP search error (`Operations error`) at the domain root | the gateway (back-ldap) does not follow the AD referrals returned below the root | scope `ldap_search_base` to your users' OU or container, whatever it is — never the bare domain root |
| Outlook "Publish to GAL" button fails | Gromox does not implement the publish MAPI ROP | let CNDS publish `userCertificate` agent-side (`publishUserCertificate`) |
| Outlook classic cannot decrypt an encrypted mail | Grommunio encrypted with **AES-GCM** (AuthEnvelopedData), which Outlook classic does not support | switch to **AES-256-CBC** |
| The server-side CBC default seems ignored | the webmail keeps a **per-user encryption default** (GCM "Recommended") | set "Default encryption algorithm = AES-256-CBC (Legacy)" per user |
| Grommunio encrypts to an old certificate | auto-encryption relies on **stored** certificates (received from signed mail), not an automatic LDAP lookup | exchange an up-to-date signed mail, or trigger the LDAP lookup; keep a single current certificate per user in the directory |

S/MIME encryption *between webmail clients* is not constrained by CBC (the web handles GCM); the constraint comes from Outlook classic.

## See also

- [SambaFederation (identity federation adapter)](/en/reference/federation/)
- [Certificate enrollment (SambaCertEnrollment)](/en/reference/cert-enrollment/)
