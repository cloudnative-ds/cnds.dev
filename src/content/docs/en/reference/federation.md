---
title: "SambaFederation (identity federation adapter)"
---
:::note[Microsoft-equivalent component]
CNDS provides a federation gateway (covering AD FS-style scenarios) from open protocols and implementations, with no Microsoft code or reverse engineering. `Active Directory` and `AD FS` are trademarks of Microsoft. See the [IP & licenses](/en/legal/).
:::


`SambaFederation` consumes the output of a [`SambaServiceAccount`](/en/reference/serviceaccount/) and **renders** it in the format a consumer expects (a GitOps pipeline, Crossplane, a script), to federate an **IdP** (Keycloak…) onto the Samba AD domain.

The `SambaServiceAccount` stays the pure primitive (account, credentials, keytab); `SambaFederation` adds the federation shape. It never deploys or configures the IdP and reads no Secret: it derives the connection facts and **references** the service account's Secret(s) in what it renders. The IdP (Keycloak, OIDC/SAML) remains the token issuer; Samba AD is its identity source.

## What an IdP speaks to Samba AD

- **LDAP** (mandatory): searching users, validating the password (bind), attributes and groups.
- **Kerberos / SPNEGO** (optional SSO, on top): a browser joined to the domain presents a ticket, the IdP validates it with the **keytab**. Even with Kerberos, the IdP uses LDAP for the attributes.

## Example — `crossplane` target

Renders, in a ConfigMap, a `UserFederation` CR of the Crossplane `keycloak` provider ready to apply:

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaFederation
metadata:
  name: keycloak
  namespace: ad
spec:
  serviceAccountRef:  # consumes a SambaServiceAccount
    name: kc-ldap
  realm: production                       # target Keycloak realm
  # usersDN: ""                           # override, otherwise the SA's baseDN
  kerberos:                               # optional: SPNEGO SSO + DNS
    serverPrincipal: HTTP/sso.corp.example.org
    dnsTarget: 10.0.0.50                  # → SambaDNSRecord A: sso → IdP
  target:
    type: crossplane
    providerConfigRef: keycloak-corp      # Crossplane keycloak ProviderConfig
    # outputName: ""                      # default: <name>-federation (ConfigMap)
    # namespaced: false                   # true = namespaced v2 API (keycloak.m.crossplane.io)
    # providerConfigKind: ProviderConfig  # or ClusterProviderConfig (namespaced model)
    # outputNamespace: ""                 # ns of the rendered CR (default: ns of the SambaFederation)
```

The `keycloak-federation` ConfigMap contains `userfederation.yaml`:

```yaml
apiVersion: ldap.keycloak.crossplane.io/v1alpha1
kind: UserFederation
spec:
  forProvider:
    realmId: production
    vendor: ad
    connectionUrl: "ldaps://corp.example.org:636"
    bindDn: "CN=svc-kc-ldap,OU=cnds,DC=corp,DC=example,DC=org"
    bindCredentialSecretRef:
      name: kc-ldap-bind
      namespace: ad
      key: bindPassword
    usersDn: "DC=corp,DC=example,DC=org"
    usernameLdapAttribute: sAMAccountName
    uuidLdapAttribute: objectGUID
    userObjectClasses: [person, organizationalPerson, user]
    editMode: READ_ONLY
    # (if keytab) allowKerberosAuthentication: true, kerberosRealm, serverPrincipal, keyTab: …
  providerConfigRef:
    name: keycloak-corp
```

The bind password is never copied: the CR **references** the `SambaServiceAccount`'s Secret (`bindCredentialSecretRef`) — it is Crossplane that reads it to configure Keycloak. You apply this ConfigMap via your GitOps; CNDS does not touch Keycloak.

For SSO, Keycloak reads the keytab from a file path: the rendered block sets `keyTab: /opt/keycloak/conf/kerberos/krb5.keytab` and reminds you to **mount** the `SambaServiceAccount`'s keytab Secret (key `krb5.keytab`) into the Keycloak pod at that path. This is the only element that is a deployment, not a CR value.

## Example — `secret` target

Renders a generic Secret of facts and pointers, consumable by any script:

```yaml
spec:
  serviceAccountRef:
    name: kc-ldap
  target:  # Secret <name>-federation
    type: secret
```

| Key | Content |
|---|---|
| `url` | Derived LDAP(S) URL |
| `bindDN` | Derived bind DN |
| `usersDN` | Search base (override or baseDN) |
| `realm` | Kerberos realm |
| `vendor` | `ad` |
| `bindUserAttr` | `sAMAccountName` |
| `passwordSecret` | pointer `<secret>#bindPassword` (the password stays in the SA's Secret) |
| `keytabSecret` | pointer `<secret>#krb5.keytab` (if keytab) |

## The SSO DNS

For SPNEGO to work, the browser must reach the IdP at the SPN's hostname (`HTTP/<host>`) and that name must resolve to the IdP. `spec.kerberos.dnsTarget` makes a managed [`SambaDNSRecord`](/en/reference/dnsrecord/) be created (`<host> A <dnsTarget>`) in the AD zone — the only SSO link that neither the IdP nor the Keycloak admin provides. The rest (Keycloak served at that hostname with a TLS certificate, browser in Negotiate, synchronized clock) is up to the infrastructure and the GPOs.

## DC hardening and simple bind

The `Hardened` profile sets `ntlm auth = disabled`, which **blocks every simple bind**: Samba validates a simple bind's password via NTLM (error `LDAP 49 / data 418 = NTLM_BLOCKED`). But Keycloak and IdPs bind the service account with a **simple bind** (`authType` = `none`/`simple`, no GSSAPI — [keycloak#43729](https://github.com/keycloak/keycloak/issues/43729)). Two paths:

- **Strict (default, zero NTLM)**: the IdP federates through the **managed gateway** `spec.gateway` (below). It connects to it with a local simple bind and the gateway carries everything in GSSAPI / AS-REQ to Samba. `require strong auth = yes` is not an obstacle: the GSSAPI security layer satisfies it on 389, without TLS.
- **Compatible (opt-in, visible)**: stay in `Hardened` with `spec.security.overrides: {ntlm auth: ntlmv2-only}` → the simple bind works again, the override is flagged `SecurityProfileWeakened`, the rest of the hardening holds. NTLMv2 and the NT hash come back.

## Managed gateway (`spec.gateway`)

`spec.gateway.enabled: true` makes the operator deploy an LDAP→GSSAPI gateway between the IdP and Samba. The IdP connects to **it** (no longer to Samba directly), and the rendered output (`secret`/`crossplane`) points to the gateway and a **generated local credential** instead of the AD password. This is what makes federation work against a `Hardened` DC without weakening anything.

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaServiceAccount
metadata:
  name: fedgw
  namespace: ad
spec:
  domainRef:
    name: corp
  sAMAccountName: fedgw
  servicePrincipalNames: [ldap/fedgw.corp.example.org]   # SPN required for KDC anti-impersonation
  keytabSecretName: fedgw-keytab                            # keytab required (includes the account's principal)
  secretName: fedgw-conn
---
apiVersion: cnds.dev/v1alpha1
kind: SambaFederation
metadata:
  name: corpfed
  namespace: ad
spec:
  serviceAccountRef:
    name: fedgw
  gateway:
    enabled: true
    tls:  # REQUIRED: issuer of the front's LDAPS cert
      issuerRef:
        name: corp-ca
        kind: Issuer
    # image: …            # default: the operator's ldap-proxy image
    # serviceType: ClusterIP   # only ClusterIP accepted (see below)
    # scheduling: {…}     # nodeSelector/affinity/tolerations/priorityClassName
  target:  # or crossplane
    type: secret
```

The gateway's front serves **LDAPS only**: no cleartext listener, no StartTLS, so the IdP cannot bind before the handshake. `spec.gateway.tls.issuerRef` is required — the operator renders a cert-manager `Certificate` for the gateway's Service DNS (SAN `<domain>-fedgw-<name>.<ns>.svc`), mounted in the pod. The IdP must trust that issuer's CA (via `spec.caTrustInjection`, below). The certificate is reloaded at each handshake: a cert-manager renewal is served without recreating the pod. `serviceType` accepts only `ClusterIP`: TLS covers confidentiality, but an endpoint outside the cluster remains a password oracle (each bind triggers a Kerberos AS-REQ for the named user → password probing, account lockout).

Rendered objects (`<domain>-fedgw-<name>`, owner-ref on the `SambaFederation`):

- a **Deployment** = `slapd` (OpenLDAP `back-ldap`, search proxied in SASL/GSSAPI on 389, listening on localhost) + a **Go front** (`:3389`) that relays the search to the local `slapd` and validates user binds by **Kerberos AS-REQ** (the password is proven by the KDC in pre-auth, never relayed as a simple bind), with KDC anti-impersonation (the account's SPN ticket decrypted with the keytab);
- a **Service** `:3389` in **LDAPS** (the address the IdP connects to) and the front's cert-manager **`Certificate`**;
- a **ConfigMap** (`slapd.conf` + `krb5.conf`);
- a local bind **Secret** (`password`, generated once) — the credential the IdP presents to the gateway, unrelated to AD.

The rendered output then points `url` → `ldaps://` of the gateway's Service, `bindDN` → `cn=<name>-gw,<baseDN>` (local DN, not an AD account), `passwordSecret` → the local bind Secret, and `keytabSecret` empty: the IdP needs neither the AD password nor a keytab — login goes through the gateway's AS-REQ. On the IdP side: a read-only simple bind, no Kerberos configuration.

Prerequisites on the `SambaServiceAccount`: `keytabSecretName` (the keytab mounted by the gateway) and at least one `servicePrincipalNames` (the SPN verified for anti-impersonation). The exported keytab always includes the account's principal (`<account>@REALM`), not only the SPNs — the gateway authenticates as the account (GSSAPI client bind) and decrypts the ticket of its SPN.

`spec.hibernation: true` scales the gateway Deployment to **zero replicas** (Service, certificate and config kept); dropping the field brings it back. Gateway-less federation (direct bind, no pod) is unaffected. See [Hibernation](/en/lifecycle/#hibernation).

## Verify

Once the IdP is configured with the rendered facts (`url`, `bindDN`, `usersDN`, `passwordSecret`), a domain user authenticates **through the IdP**: the IdP binds to the gateway with a simple bind, which proves the password with a **Kerberos AS-REQ** to the KDC — never over NTLM. A successful login issues a token (OIDC/SAML) carrying the attributes synced from the directory (`mail`, `displayName`…); a wrong password is rejected by the KDC.

The chain holds for any consumer **downstream** of the IdP: an external identity provider — a cloud User Pool, say — that federates the IdP in turn sees the domain user, attributes included.

## CA trust (render-only)

For the LDAPS bind to validate, the IdP must trust the CA that signs the served certificate: the DC's in a direct connection, or — with a gateway — the one of the issuer `spec.gateway.tls.issuerRef`. `spec.caTrustInjection` (opt-in) makes the operator **render** — never apply — two extra keys in the output ConfigMap (`crossplane` target); point `caBundleConfigMap` at the matching CA:

```yaml
spec:
  serviceAccountRef:
    name: kc-ldap
  caTrustInjection:
    enabled: true
    keycloakRef:  # target of the fragment (never patched)
      name: keycloak
      namespace: keycloak
    caBundleConfigMap:  # ConfigMap in the ns of THIS SambaFederation
      name: dc-ca-source
      key: ca.crt         # optional, defaults to ca.crt
  target:
    type: crossplane
    namespaced: true
    providerConfigRef: keycloak-escrire
```

- `trust-bundle.yaml`: a trust-manager Bundle with the CA in `inLine` (targeting a Secret in the Keycloak ns — the Keycloak 26 operator wants a Secret, not a ConfigMap);
- `truststores-patch.yaml`: the `spec.truststores` fragment to add to the Keycloak CR.

:::caution[Production truststore: no test CA]
A Keycloak's truststore serves **all** its outbound connections (LDAP, SMTP, brokering). Never put a test CA in it: its compromised key would allow impersonating any of those services. For the gateway, use a dedicated issuer whose key is guarded like a production secret, or a test Keycloak for trials.
:::

The operator reads the CA from a ConfigMap in **your** namespace (public material, not a Secret) and writes nothing into the IdP's ns nor patches its CR. You apply the Bundle (trust-manager propagates it) and the fragment.

## Security

- The operator reads no Secret: it derives the facts and references the service account's Secret; the gateway's bind Secret is created *create-once* (never re-read). The rendered connection Secret (`secret` target), however, is **migrated** when the URL changes: as it has no `update` on Secrets, the operator deletes and recreates it when `status.connectionURL` no longer matches — an existing `ldap://` federation thus moves to `ldaps://` (a single recreation, stable afterwards). RBAC: `configmaps` (CRUD), `services`/`deployments`/`certificates` (CRUD, for the managed gateway), `secrets` (`create`/`delete` only).
- It never applies another operator's CR, nor patches it: it **renders** (UserFederation, CA Bundle, truststores fragment), you apply (Crossplane/GitOps). No coupling, no write into the IdP's ns.
