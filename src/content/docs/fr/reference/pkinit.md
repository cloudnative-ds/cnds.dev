---
title: "Login par certificat (PKINIT)"
---

`SambaDomain.spec.pkinit` active l'**ouverture de session par certificat** (PKINIT) sur les contrôleurs du domaine : un certificat émis par une CA de confiance authentifie un utilisateur sans mot de passe. C'est la base du smart-card logon et d'EAP-TLS.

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
    ekuChecking: scLogin                           # EKU exigé sur le cert client : none | scLogin | kpClientAuth
    caIssuance:                                    # recommandé (clients réels)
      address: http://openbao.openbao.svc.cluster.local:8200
      mount: pki-samba
      role: kdc
      tokenSecretRef:  # token DÉDIÉ, scopé cel/sign/kdc SEUL
        name: pki-sign-kdc
        key: token
      crlIssuers: [pki-samba]                      # (option) mounts PKI dont le KDC lit la CRL (révocation PKINIT)
```

:::danger[Token KDC distinct du token runtime du serveur d'enrôlement]
`caIssuance.tokenSecretRef` doit être un token **séparé**, scopé à `cel/sign/kdc` seul — jamais le même secret que le `spec.openbao.tokenSecretRef` du [`SambaCertEnrollment`](/fr/reference/cert-enrollment/). Un token qui signe un rôle de logon est un équivalent Domain Admin ; un token qui signe `kdc` permet un KDC pirate. Les tenir séparés empêche le pod d'enrôlement de forger un certificat KDC et le DC de forger un certificat de logon. Voir [Permissions des tokens](/fr/reference/cert-enrollment/#permissions-des-tokens).
:::

## Fonctionnement

Le KDC de Samba est **Heimdal**. L'agent écrit sa configuration PKINIT dans une section `[kdc]` de `krb5.conf` (`enable-pkinit`, `pkinit_identity`, `pkinit_anchors`, `pkinit_principal_in_certificate = yes`) — pas le `kdc.conf` de style MIT, que Heimdal ignore silencieusement.

- **Certificat du KDC (CA-signé, `caIssuance`).** Un vrai client (Windows, MIT) valide le certificat du KDC contre la CA du NTAuth ; un certificat auto-signé est rejeté. Avec `caIssuance`, un init-container du pod DC enrôle le certificat KDC auprès de la PKI (`cel/sign/<role>`) et le dépose pour l'agent. L'opérateur ne lit jamais le token (le kubelet le monte) ; l'agent ne détient aucune clé de CA.
- **Confiance envers les certificats clients.** Elle vient du magasin NTAuth : publiez la CA émettrice avec [`SambaTrustedCA`](/fr/reference/trustedca/). L'agent lit NTAuth au démarrage et configure les ancres du KDC.
- **Mapping fort (KB5014754).** Le certificat client doit porter le SID du compte (extension `szOID-NTDS-CA-SECURITY-EXT`), sinon le KDC refuse (« certificate not allowed to impersonate principal »). Le compte doit aussi avoir un `userPrincipalName` correspondant au SAN UPN du certificat.
- **`ekuChecking` — quel EKU le KDC exige du certificat client** (MIT `pkinit_eku_checking`) : `none` (défaut, conservé pour les domaines existants : accepte tout certificat d'une CA publiée portant un UPN — permissif) ; `scLogin` exige l'EKU **Microsoft Smart Card Logon** (le template de logon) ; `kpClientAuth` exige `id-pkinit-KPClientAuth`. Durcir ce champ refuse d'un coup tout certificat sans l'EKU requis → ne le resserrer qu'une fois le template de logon émis.
- **`caIssuance.crlIssuers`** (option) : les mounts PKI OpenBao dont le KDC va lire la **CRL** pour vérifier la révocation des certificats clients au PKINIT. Vide = pas de vérification de révocation (le KDC accepte un certificat tant qu'il chaîne au NTAuth).

Sans `caIssuance`, l'agent auto-signe le certificat KDC. Un tel certificat ne chaîne pas vers le NTAuth : seul un client qui ancre directement ce certificat fonctionne (`kinit -X X509_anchors=FILE:kdc.crt`). Réservé au développement ; pour des clients réels, utilisez `caIssuance`.

:::caution[Adresse joignable par le pod DC]
Le pod DC tourne en `dnsPolicy: None` avec un domaine de recherche AD : `caIssuance.address` doit être un **FQDN** (`…svc.cluster.local`), pas le nom court `.svc`.
:::

:::caution[Changement de CA : redémarrez le pod du DC]
Les ancres de confiance du KDC sont construites au démarrage du DC. Après avoir publié ou retiré une `SambaTrustedCA`, redémarrez le pod du DC (un à la fois).
:::

## Certificats clients (logon)

Émettez les certificats de logon via [l'enrôlement (`SambaCertEnrollment`)](/fr/reference/cert-enrollment/) avec un template de scope `logonsid` : il porte `clientAuth` + Smart Card Logon, et le serveur y stampe le SID tiré du PAC Kerberos de l'appelant (le mapping fort), sans que vous ayez à le fournir.

```yaml
kind: SambaCertEnrollment
spec:
  templates:
    - name: Logon  # cert de logon PKINIT (UPN + SID)
      role: logon
      scope: logonsid
```

La clé privée peut vivre sur une **YubiKey (PIV)** ou une carte à puce — PKINIT est le protocole du smart-card logon.

## Vérifier (client Linux)

```
kinit -X X509_user_identity=FILE:user.crt,user.key \
      -X X509_anchors=FILE:client-ca.crt \
      alice@CORP.EXAMPLE.ORG
klist   # → krbtgt/CORP.EXAMPLE.ORG : TGT obtenu par certificat, sans mot de passe
```

Token matériel : `kinit -X X509_user_identity='PKCS11:/usr/lib/opensc-pkcs11.so' alice@CORP.EXAMPLE.ORG` (demande le PIN ; la clé ne quitte jamais le matériel).
