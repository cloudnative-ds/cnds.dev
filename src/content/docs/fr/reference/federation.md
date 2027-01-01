---
title: "SambaFederation (adaptateur de fédération d'identité)"
---

:::note[Composant équivalent Microsoft]
CNDS fournit une passerelle de fédération (couvrant des scénarios type AD FS) à partir de protocoles et d'implémentations ouverts, sans code ni rétro-ingénierie Microsoft. `Active Directory` et `AD FS` sont des marques de Microsoft. Voir la page [propriété intellectuelle et licences](/fr/legal/).
:::

`SambaFederation` consomme la sortie d'un [`SambaServiceAccount`](/fr/reference/serviceaccount/) et la **rend** dans le format attendu par un consommateur (un pipeline GitOps, Crossplane, un script), pour fédérer un **IdP** (Keycloak…) sur le domaine Samba AD.

Le `SambaServiceAccount` reste la primitive pure (compte, identifiants, keytab) ; `SambaFederation` ajoute la forme fédération. Il ne déploie ni ne configure jamais l'IdP et ne lit aucun Secret : il dérive les facts de connexion et **référence** le ou les Secrets du service account dans ce qu'il rend. L'IdP (Keycloak, OIDC/SAML) reste l'émetteur de jetons ; Samba AD en est la source d'identité.

![SambaServiceAccount (compte + keytab) → SambaFederation (rend la config de fédération) → IdP Keycloak → Samba AD en LDAP (recherche + bind) et Kerberos/SPNEGO (SSO, option).](/assets/federation-flow.svg)

## Ce qu'un IdP parle à Samba AD

- **LDAP** (obligatoire) : recherche des utilisateurs, validation du mot de passe (bind), attributs et groupes.
- **Kerberos / SPNEGO** (option SSO, par-dessus) : un navigateur joint au domaine présente un ticket, l'IdP le valide avec le **keytab**. Même avec Kerberos, l'IdP utilise LDAP pour les attributs.

## Exemple — target `crossplane`

Rend, dans un ConfigMap, une CR `UserFederation` du provider Crossplane `keycloak` prête à appliquer :

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaFederation
metadata:
  name: keycloak
  namespace: ad
spec:
  serviceAccountRef:  # consomme un SambaServiceAccount
    name: kc-ldap
  realm: production                       # realm Keycloak cible
  # usersDN: ""                           # override, sinon le baseDN du SA
  kerberos:                               # optionnel : SSO SPNEGO + DNS
    serverPrincipal: HTTP/sso.corp.example.org
    dnsTarget: 10.0.0.50                  # → SambaDNSRecord A: sso → IdP
  target:
    type: crossplane
    providerConfigRef: keycloak-corp      # ProviderConfig Crossplane keycloak
    # outputName: ""                      # défaut: <name>-federation (ConfigMap)
    # namespaced: false                   # true = API v2 namespacée (keycloak.m.crossplane.io)
    # providerConfigKind: ProviderConfig  # ou ClusterProviderConfig (modèle namespacé)
    # outputNamespace: ""                 # ns de la CR rendue (défaut : ns de la SambaFederation)
```

Le ConfigMap `keycloak-federation` contient `userfederation.yaml` :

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
    # (si keytab) allowKerberosAuthentication: true, kerberosRealm, serverPrincipal, keyTab: …
  providerConfigRef:
    name: keycloak-corp
```

Le mot de passe de bind n'est jamais copié : la CR **référence** le Secret du `SambaServiceAccount` (`bindCredentialSecretRef`) — c'est Crossplane qui le lit pour configurer Keycloak. Vous appliquez ce ConfigMap via votre GitOps ; CNDS ne touche pas Keycloak.

Pour le SSO, Keycloak lit le keytab depuis un chemin fichier : le bloc rendu pose `keyTab: /opt/keycloak/conf/kerberos/krb5.keytab` et rappelle de **monter** le Secret keytab du `SambaServiceAccount` (clé `krb5.keytab`) dans le pod Keycloak à ce chemin. C'est le seul élément qui est un déploiement, pas une valeur de CR.

## Exemple — target `secret`

Rend un Secret générique de facts et pointeurs, consommable par n'importe quel script :

```yaml
spec:
  serviceAccountRef:
    name: kc-ldap
  target:  # Secret <name>-federation
    type: secret
```

| Clé | Contenu |
|---|---|
| `url` | URL LDAP(S) dérivée |
| `bindDN` | DN de bind dérivé |
| `usersDN` | base de recherche (override ou baseDN) |
| `realm` | realm Kerberos |
| `vendor` | `ad` |
| `bindUserAttr` | `sAMAccountName` |
| `passwordSecret` | pointeur `<secret>#bindPassword` (le mot de passe reste dans le Secret du SA) |
| `keytabSecret` | pointeur `<secret>#krb5.keytab` (si keytab) |

## Le DNS du SSO

Pour que SPNEGO fonctionne, le navigateur doit atteindre l'IdP au hostname du SPN (`HTTP/<host>`) et ce nom doit résoudre vers l'IdP. `spec.kerberos.dnsTarget` fait créer un [`SambaDNSRecord`](/fr/reference/dnsrecord/) managé (`<host> A <dnsTarget>`) dans la zone AD — le seul lien SSO que ni l'IdP ni l'admin Keycloak ne fournissent. Le reste (Keycloak servi à ce hostname avec un certificat TLS, navigateur en Negotiate, horloge synchronisée) relève de l'infra et des GPO.

## Durcissement DC et simple bind

Le profil `Hardened` pose `ntlm auth = disabled`, ce qui **bloque tout simple bind** : Samba valide le mot de passe d'un simple bind via NTLM (erreur `LDAP 49 / data 418 = NTLM_BLOCKED`). Or Keycloak et les IdP bindent le compte de service **en simple bind** (`authType` = `none`/`simple`, pas de GSSAPI — [keycloak#43729](https://github.com/keycloak/keycloak/issues/43729)). Deux voies :

- **Strict (défaut, zéro NTLM)** : l'IdP fédère à travers la **passerelle managée** `spec.gateway` (ci-dessous). Il s'y connecte en simple bind local et la passerelle porte tout en GSSAPI / AS-REQ vers Samba. `require strong auth = yes` n'est pas un obstacle : la couche de sécurité GSSAPI le satisfait sur le 389, sans TLS.
- **Compatible (opt-in, visible)** : rester en `Hardened` avec `spec.security.overrides: {ntlm auth: ntlmv2-only}` → le simple bind refonctionne, l'override est flaggé `SecurityProfileWeakened`, le reste du durcissement tient. NTLMv2 et le hash NT reviennent.

## Passerelle managée (`spec.gateway`)

`spec.gateway.enabled: true` fait déployer par l'opérateur une passerelle LDAP→GSSAPI entre l'IdP et Samba. L'IdP se connecte à **elle** (plus à Samba directement), et la sortie rendue (`secret`/`crossplane`) pointe vers la passerelle et une **cred locale générée** au lieu du mot de passe AD. C'est ce qui fait fonctionner la fédération contre un DC `Hardened` sans rien affaiblir.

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
  servicePrincipalNames: [ldap/fedgw.corp.example.org]   # SPN requis pour l'anti-usurpation KDC
  keytabSecretName: fedgw-keytab                            # keytab requis (inclut le principal du compte)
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
    tls:  # REQUIS : émetteur du cert LDAPS du front
      issuerRef:
        name: corp-ca
        kind: Issuer
    # image: …            # défaut: image ldap-proxy de l'opérateur
    # serviceType: ClusterIP   # seul ClusterIP accepté (voir ci-dessous)
    # scheduling: {…}     # nodeSelector/affinity/tolerations/priorityClassName
  target:  # ou crossplane
    type: secret
```

Le front de la passerelle sert **LDAPS uniquement** : plus d'écoute en clair, pas de StartTLS, donc l'IdP ne peut pas binder avant le handshake. `spec.gateway.tls.issuerRef` est requis — l'opérateur rend un `Certificate` cert-manager pour le DNS du Service de la passerelle (SAN `<domaine>-fedgw-<nom>.<ns>.svc`), monté dans le pod. L'IdP doit truster la CA de cet émetteur (via `spec.caTrustInjection`, ci-dessous). Le certificat est rechargé à chaque handshake : un renouvellement cert-manager est servi sans recréer le pod. `serviceType` n'accepte que `ClusterIP` : le TLS couvre la confidentialité, mais un endpoint hors cluster reste un oracle à mot de passe (chaque bind déclenche un AS-REQ Kerberos pour l'utilisateur nommé → test de mots de passe, verrouillage de comptes).

Objets rendus (`<domaine>-fedgw-<nom>`, owner-ref sur la `SambaFederation`) :

- un **Deployment** = `slapd` (OpenLDAP `back-ldap`, recherche proxifiée en SASL/GSSAPI sur le 389, en écoute localhost) + un **front Go** (`:3389`) qui relaie la recherche au `slapd` local et valide les binds utilisateur par **AS-REQ Kerberos** (le mot de passe est éprouvé par le KDC en pré-auth, jamais relayé en simple bind), avec anti-usurpation du KDC (ticket du SPN du compte déchiffré avec le keytab) ;
- un **Service** `:3389` en **LDAPS** (l'adresse où l'IdP se connecte) et le **`Certificate`** cert-manager du front ;
- une **ConfigMap** (`slapd.conf` + `krb5.conf`) ;
- un **Secret** de bind local (`password`, généré une fois) — la cred que l'IdP présente à la passerelle, sans rapport avec AD.

La sortie rendue pointe alors `url` → `ldaps://` du Service de la passerelle, `bindDN` → `cn=<nom>-gw,<baseDN>` (DN local, pas un compte AD), `passwordSecret` → le Secret de bind local, et `keytabSecret` vide : l'IdP n'a besoin ni du mot de passe AD ni d'un keytab — le login passe par l'AS-REQ de la passerelle. Côté IdP : un simple bind en lecture seule, aucune configuration Kerberos.

Prérequis sur le `SambaServiceAccount` : `keytabSecretName` (le keytab monté par la passerelle) et au moins un `servicePrincipalNames` (le SPN vérifié pour l'anti-usurpation). Le keytab exporté inclut toujours le principal du compte (`<compte>@REALM`), pas seulement les SPN — la passerelle s'authentifie en tant que compte (bind client GSSAPI) et déchiffre le ticket de son SPN.

`spec.hibernation: true` met le Deployment de la passerelle à **zéro réplica** (Service, certificat et config gardés) ; retirer le champ la relance. La fédération sans passerelle (bind direct, sans pod) n'est pas concernée. Voir [Hibernation](/fr/lifecycle/#hibernation).

## Vérifier

Une fois l'IdP configuré avec les facts rendus (`url`, `bindDN`, `usersDN`, `passwordSecret`), un utilisateur du domaine s'authentifie **à travers l'IdP** : l'IdP binde la passerelle en simple bind, qui éprouve le mot de passe par **AS-REQ Kerberos** au KDC — jamais par NTLM. Une connexion réussie émet un jeton (OIDC/SAML) portant les attributs synchronisés depuis l'annuaire (`mail`, `displayName`…) ; un mot de passe erroné est rejeté par le KDC.

La chaîne vaut pour tout consommateur **en aval** de l'IdP : un fournisseur d'identité externe — un User Pool cloud, par exemple — qui fédère l'IdP voit à son tour l'utilisateur du domaine, attributs compris.

## CA trust (render-only)

Pour que le bind LDAPS valide, l'IdP doit truster la CA qui signe le certificat servi : celle du DC en connexion directe, ou — avec une passerelle — celle de l'émetteur `spec.gateway.tls.issuerRef`. `spec.caTrustInjection` (opt-in) fait **rendre** par l'opérateur — jamais appliquer — deux clés supplémentaires dans le ConfigMap de sortie (target `crossplane`) ; pointez `caBundleConfigMap` sur la CA correspondante :

```yaml
spec:
  serviceAccountRef:
    name: kc-ldap
  caTrustInjection:
    enabled: true
    keycloakRef:  # cible du fragment (jamais patché)
      name: keycloak
      namespace: keycloak
    caBundleConfigMap:  # ConfigMap dans le ns de CETTE SambaFederation
      name: dc-ca-source
      key: ca.crt         # optionnel, défaut ca.crt
  target:
    type: crossplane
    namespaced: true
    providerConfigRef: keycloak-escrire
```

- `trust-bundle.yaml` : un Bundle trust-manager avec la CA en `inLine` (ciblant un Secret dans le ns Keycloak — l'opérateur Keycloak 26 veut un Secret, pas un ConfigMap) ;
- `truststores-patch.yaml` : le fragment `spec.truststores` à ajouter au CR Keycloak.

:::caution[Truststore de prod : pas de CA de test]
Le truststore d'un Keycloak sert **toutes** ses connexions sortantes (LDAP, SMTP, courtage). N'y mettez jamais une CA de test : sa clé compromise permettrait d'usurper n'importe lequel de ces services. Pour la passerelle, utilisez un émetteur dédié dont la clé est gardée comme un secret de prod, ou un Keycloak de test pour les essais.
:::

L'opérateur lit la CA depuis un ConfigMap de **votre** namespace (matière publique, pas un Secret) et n'écrit rien dans le ns de l'IdP ni ne patche son CR. Vous appliquez le Bundle (trust-manager le propage) et le fragment.

## Sécurité

- L'opérateur ne lit aucun Secret : il dérive les facts et référence le Secret du service account ; le Secret de bind de la passerelle est créé en *create-once* (jamais relu). Le Secret de connexion rendu (target `secret`) est en revanche **migré** quand l'URL change : n'ayant pas `update` sur les Secrets, l'opérateur le supprime et le recrée quand `status.connectionURL` ne correspond plus — une fédération `ldap://` existante passe ainsi à `ldaps://` (une seule recréation, stable ensuite). RBAC : `configmaps` (CRUD), `services`/`deployments`/`certificates` (CRUD, pour la passerelle managée), `secrets` (`create`/`delete` seulement).
- Il n'applique jamais la CR d'un autre opérateur, ni ne la patche : il **rend** (UserFederation, Bundle CA, fragment truststores), vous appliquez (Crossplane/GitOps). Aucun couplage, aucune écriture dans le ns de l'IdP.
