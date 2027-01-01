---
title: "Groupware (Gromox / Grommunio) sur CNDS"
---

:::note[Composant tiers]
Gromox et Grommunio sont des logiciels **tiers** (groupware de classe Exchange), non fournis ni maintenus par CNDS. Cette page décrit comment les **intégrer** à un domaine CNDS : authentification et annuaire via la [passerelle de fédération](/fr/reference/federation/), et S/MIME via la [PKI CNDS](/fr/reference/cert-enrollment/). `Microsoft`, `Exchange` et `Outlook` sont des marques de Microsoft ; voir la page [propriété intellectuelle et licences](/fr/legal/).
:::

Gromox est un moteur de messagerie/agenda compatible MAPI/HTTP, EWS, ActiveSync, IMAP/POP3 et CalDAV/CardDAV ; Grommunio ajoute la webmail et l'administration. Intégré à CNDS, il **authentifie ses utilisateurs et prend son annuaire dans Samba AD** — sans NTLM, sans credentials AD stockés dans le groupware — et peut émettre/consommer des certificats **S/MIME** issus de l'autoenrollment CNDS.

## Architecture

Le domaine CNDS est durci (NTLM désactivé), donc un groupware ne peut pas se lier directement au DC en bind simple. L'intégration passe par la **passerelle de fédération** (`SambaFederation`), qui présente un endpoint LDAPS et traduit les binds utilisateur en **AS-REQ Kerberos** contre le DC :

![Architecture : client → Gromox/Grommunio → passerelle de fédération (LDAP puis AS-REQ Kerberos) → Samba AD CNDS.](/assets/integration-gromox-grommunio.svg)

L'utilisateur se connecte avec son **mot de passe AD** ; le groupware ne détient aucun identifiant AD.

## Authentification et annuaire

Ce sont des **fichiers de configuration Gromox / Grommunio** : ils vivent du côté du groupware, **pas** dans le `values.yaml` de CNDS. CNDS ne fournit que le point d'entrée : l'endpoint LDAPS de la [passerelle de fédération](/fr/reference/federation/) et un compte de *bind* à y renseigner.

Les quatre valeurs à renseigner :

| Valeur | Ce que c'est |
|---|---|
| `<passerelle>` | nom de Service de la passerelle `SambaFederation`, p. ex. `corp-fedgw.ad.svc.cluster.local`, port **3389** (LDAPS) |
| `<bind-dn>` et `<bind-pass>` | compte de *bind* de la passerelle (propre à la passerelle, ce **n'est pas** un compte AD) |
| `<base-utilisateurs>` | le DN où vivent **vos** utilisateurs — une OU ou un conteneur **sous** la racine du domaine, à votre choix (p. ex. `OU=Personnel,DC=exemple,DC=org` ou `CN=Users,DC=exemple,DC=org`). N'indiquez **pas** la racine nue du domaine (voir [Limitations](#limitations-connues)) |
| `<ca-passerelle>` | la CA qui signe le certificat LDAPS de la passerelle, pour la confiance TLS |

### Les fichiers

`ldap_adaptor.cfg` pointe l'authentification de Gromox (`authmgr` + `ldap_adaptor`) sur la passerelle, pas sur le DC :

```ini
ldap_host=ldaps://<passerelle>:3389
ldap_start_tls=false
ldap_bind_user=<bind-dn>
ldap_bind_pass=<bind-pass>
ldap_search_base=<base-utilisateurs>
ldap_mail_attr=mail
ldap_object_id=objectGUID
```

En complément : `auth_backend_selection=ldap` dans `gromox.cfg` (bascule l'auth sur LDAP) et la confiance TLS du certificat LDAPS de la passerelle (`TLS_CACERT <ca-passerelle>` dans `/etc/openldap/ldap.conf`, ou la CA dans le magasin système).

### Les appliquer via le chart grommunio

Le chart grommunio expose les hooks `core.extraVolumes` / `core.extraVolumeMounts` et `extraObjects`. Montez donc ces fichiers depuis une **ConfigMap**, dans le `values.yaml` du chart — déclaratif et reproductible, sans éditer le conteneur :

```yaml
# values.yaml du chart grommunio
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
    - name: gromox-cnds                                          # plugin S/MIME (voir section S/MIME)
      mountPath: /usr/share/grommunio-web/plugins/smime/config.php
      subPath: smime-config.php
      readOnly: true

extraObjects:                        # la ConfigMap, créée dans la même release
  - apiVersion: v1
    kind: ConfigMap
    metadata:
      name: gromox-cnds-auth
    data:
      ldap_adaptor.cfg: |
        ldap_host=ldaps://<passerelle>:3389
        ldap_start_tls=false
        ldap_bind_user=<bind-dn>
        ldap_bind_pass=<bind-pass>
        ldap_search_base=<base-utilisateurs>
        ldap_mail_attr=mail
        ldap_object_id=objectGUID
      smime-config.php: |
        <?php
        define('PLUGIN_SMIME_LDAP_URI', 'ldaps://<passerelle>:3389');
        define('PLUGIN_SMIME_LDAP_BASE_DN', '<base-utilisateurs>');
        define('PLUGIN_SMIME_LDAP_BIND_DN', '<bind-dn>');
        define('PLUGIN_SMIME_LDAP_BIND_PASSWORD', '<bind-pass>');
```

:::note[À savoir sur ce montage]
- Un montage `subPath` **ne se recharge pas à chaud** : redémarrez le pod `core` après un changement de ConfigMap.
- `ldap_adaptor.cfg` et `config.php` vous appartiennent entièrement, d'où un overlay propre. `auth_backend_selection` vit en revanche dans `gromox.cfg`, un fichier que grommunio possède déjà : montez-en la version complète ou réglez-le une fois, car un overlay `subPath` **remplacerait** tout `gromox.cfg`.
- `<bind-pass>` est un mot de passe : préférez un Secret (monté de la même façon) à une ConfigMap en clair pour la production.
:::

Enfin, chaque boîte aux lettres doit être **liée à son objet AD** par son `externid` (= `objectGUID` de l'utilisateur). Une boîte dont l'`externid` est vide s'authentifie en local (mot de passe Gromox) ; une boîte dont l'`externid` est posé s'authentifie en LDAP via la passerelle, donc avec le mot de passe AD. Normalement, c'est `grommunio-admin ldap downsync` qui crée la boîte **et** pose l'`externid` (voir [Limitations](#limitations-connues)).

## S/MIME

Le S/MIME de bout en bout (signature et chiffrement) repose sur trois briques CNDS, plus la configuration du plugin S/MIME de Grommunio.

![Cycle de vie S/MIME : émission (CEP/CES) → publication du certificat public dans userCertificate → découverte via la passerelle et chiffrement.](/assets/smime-gromox-grommunio.svg)

### 1. Émettre des certificats S/MIME (scope `smime`)

Ajoutez un template de **scope `smime`** à votre [`SambaCertEnrollment`](/fr/reference/cert-enrollment/). Ce scope produit un certificat utilisateur adapté au courrier :

- EKU **`emailProtection`** (Secure Email) — pour que les clients le traitent comme un certificat de messagerie ;
- SAN **`rfc822Name`** (l'adresse e-mail) — pour que les clients le mappent à la boîte ;
- `KeyUsage` **`digitalSignature` + `keyEncipherment`** — pour signer **et** déchiffrer.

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
  publishUserCertificate: true          # publie les certs S/MIME dans userCertificate (étape 2)
  openbao:
    address: http://openbao.openbao.svc:8200
    mount: pki
    tokenSecretRef:                      # signature (cel/sign)
      name: ces-bao
      key: token
    provisionTokenSecretRef:             # crée le rôle CEL
      name: ces-bao-prov
      key: token
    publishTokenSecretRef:               # lecture seule (list certs) pour la publication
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

`scope: smime` est **opt-in** : le scope `user` nu n'émet qu'un certificat *Client Authentication*. L'autoenrollment **par utilisateur** nécessite une GPO de classe USER, que l'opérateur pose automatiquement quand un template user/smime est présent.

### 2. Publier les certificats dans l'annuaire (`userCertificate`)

Pour chiffrer *vers* un destinataire, son client a besoin du certificat **public** de ce destinataire, publié dans son attribut AD `userCertificate` — exactement comme le flag « publier dans l'Active Directory » d'un template AD CS.

`spec.publishUserCertificate: true` active ce comportement : l'agent in-DC lit les certificats émis dans la PKI OpenBao (lecture seule, via `publishTokenSecretRef`), filtre les certificats S/MIME, et écrit le `userCertificate` de chaque utilisateur par une opération locale sur l'annuaire. Aucun bind sortant, aucune écriture par le client.

:::note[Publier côté client ne fonctionne pas]
Gromox n'implémente pas l'opération MAPI de publication de certificat dans la GAL : le bouton **« Publier vers la liste d'adresses globale »** d'Outlook échoue. C'est précisément pourquoi CNDS publie `userCertificate` **côté serveur** (agent). N'utilisez pas le bouton Outlook.
:::

### 3. Configurer le plugin S/MIME de Grommunio

- **Confiance de la CA** : placez la CA racine CNDS dans le magasin que le plugin utilise pour valider les signatures (`/etc/ssl/certs`, via `update-ca-certificates`).
- **Recherche des certificats destinataires (LDAP)** : le plugin interroge la passerelle via les `define('PLUGIN_SMIME_LDAP_*', …)` de son `config.php`. Ce fichier se monte avec le même mécanisme que l'authentification — la clé `smime-config.php` de la ConfigMap et le `extraVolumeMounts` vers `.../plugins/smime/config.php` sont déjà dans l'exemple de la section [Authentification](#les-appliquer-via-le-chart-grommunio). Il reprend les mêmes `<passerelle>` / `<base-utilisateurs>` / `<bind-dn>` / `<bind-pass>`.
- **Algorithme de chiffrement** : pour l'interopérabilité avec **Outlook classic**, utilisez **AES-256-CBC** (voir [Limitations](#limitations-connues)). C'est réglable par utilisateur dans la webmail (*Settings → S/MIME → Default encryption algorithm → AES-256-CBC (Legacy)*) et comme défaut serveur (`PLUGIN_SMIME_CIPHER_NAME=aes-256-cbc`).

## Validé

Sur un domaine CNDS (AWS, Windows 11 réel), ont été prouvés de bout en bout :

- **Authentification + annuaire** : Outlook classic (MAPI) et webmail Grommunio, deux utilisateurs AD, via la passerelle.
- **Courrier interne** client-à-client (Outlook ↔ webmail).
- **S/MIME signature** : mail signé validé dans Outlook **et** dans la webmail (chaîne jusqu'à la CA CNDS).
- **S/MIME chiffrement** bidirectionnel : Outlook ↔ webmail, via le `userCertificate` auto-publié.

## Limitations connues

| Symptôme | Cause | Mesure |
|---|---|---|
| `grommunio-admin ldap downsync` échoue (RecursionError / TypeError) | bug de l'image admin-api | créer la boîte à la main et poser `externid` directement ; corriger l'image en amont |
| Recherche LDAP en erreur (`Operations error`) sur la racine du domaine | la passerelle (back-ldap) ne suit pas les référrals AD renvoyés sous la racine | scoper `ldap_search_base` sur l'OU ou le conteneur de vos utilisateurs, quel qu'il soit — jamais la racine nue du domaine |
| Bouton Outlook « Publier vers la GAL » échoue | Gromox n'implémente pas le ROP MAPI de publication | laisser CNDS publier `userCertificate` côté agent (`publishUserCertificate`) |
| Outlook classic ne déchiffre pas un mail chiffré | Grommunio a chiffré en **AES-GCM** (AuthEnvelopedData), qu'Outlook classic ne gère pas | passer en **AES-256-CBC** |
| Le défaut serveur CBC semble ignoré | la webmail conserve un **défaut de chiffrement par utilisateur** (GCM « Recommended ») | régler « Default encryption algorithm = AES-256-CBC (Legacy) » par utilisateur |
| Grommunio chiffre vers un ancien certificat | l'auto-chiffrement s'appuie sur les certificats **stockés** (reçus de mails signés), pas sur une recherche LDAP automatique | échanger un mail signé à jour, ou déclencher la recherche LDAP ; un seul certificat courant par utilisateur dans l'annuaire |

Le chiffrement S/MIME *entre clients webmail* n'est pas limité par la contrainte CBC (le web gère GCM) ; la contrainte vient d'Outlook classic.

## Voir aussi

- [SambaFederation (adaptateur de fédération d'identité)](/fr/reference/federation/)
- [Enrôlement de certificats (SambaCertEnrollment)](/fr/reference/cert-enrollment/)
