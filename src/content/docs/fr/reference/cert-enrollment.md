---
title: "Enrôlement de certificats (SambaCertEnrollment)"
---

`SambaCertEnrollment` expose les Web Services d'enrôlement de certificats Windows — **CEP** (MS-XCEP) et **CES** (MS-WSTEP) — devant une **CA OpenBao/Vault existante**. Il remplace l'**autoenrollment** d'AD CS. L'opérateur référence OpenBao ; il ne le déploie pas et ne détient pas la clé de la CA.

## Prérequis OpenBao : moteur PKI + rôle CEL

Côté OpenBao (hors CNDS) : un moteur **PKI** monté avec une CA. L'émission passe par un **rôle CEL** (`cel/roles/<role>`, OpenBao ≥ 2.3.1), pas un rôle `roles/` classique.

L'autoenrollment machine Windows soumet un CSR **sans sujet** (le template n'a pas le bit *enrollee-supplies-subject*), et le certificat émis doit porter l'extension **certificate-template** (OID `1.3.6.1.4.1.311.21.7`) — sinon Windows ré-enrôle à chaque cycle de GPO. Un rôle CEL nomme le certificat depuis l'identité authentifiée et ajoute cette extension ; un rôle `sign/` classique ne sait faire ni l'un ni l'autre.

L'opérateur provisionne le rôle CEL automatiquement quand `spec.openbao.provisionTokenSecretRef` est fourni : un init-container le crée ou le met à jour par template (sujet depuis l'identité Kerberos authentifiée, KeyUsage, EKU, validité, extension template). Sans ce token, créez le rôle vous-même (`cel/roles/<role>`).

## Permissions des tokens

Deux à trois tokens, à privilèges séparés.

**Token de signature** (`spec.openbao.tokenSecretRef`) — monté dans le serveur d'enrôlement au runtime. Il ne peut que **signer** :

```hcl
# Un chemin par rôle utilisé dans spec.templates[].role (moindre privilège) :
path "pki/cel/sign/server" { capabilities = ["update"] }
path "pki/cel/sign/user"   { capabilities = ["update"] }
```

:::caution[Un chemin par rôle, aligné sur les templates]
Le token runtime ne peut signer **que** les rôles listés. Ajouter un template (`spec.templates`) avec un nouveau rôle sans ajouter son `cel/sign/<role>` ici fait échouer la signature en **`403 permission denied`**. Tenez cette policy alignée sur les `role` de `spec.templates`. Un wildcard `cel/sign/*` l'éviterait mais élargit le privilège : à proscrire.
:::

**Token de provision** (`spec.openbao.provisionTokenSecretRef`, optionnel) — monté **uniquement** dans l'init-container de provisioning, qui crée les rôles CEL puis s'arrête :

```hcl
path "pki/cel/roles/*" { capabilities = ["create", "update"] }
```

Rien d'autre n'est nécessaire :

- **Pas** de `issue` : CNDS signe un CSR fourni par le client (`cel/sign`), il ne génère jamais la clé côté serveur.
- **Pas** de lecture `pki/cert/ca` : l'endpoint CA d'OpenBao est public (non authentifié) ; l'opérateur récupère la CA pour la publier sans token.
- **Pas** d'accès `config`, `root`, ni à d'autres montages.

**Token de révocation** (`spec.openbao.revokeTokenSecretRef`, optionnel) — monté **uniquement** dans le Job qu'une [`SambaCertRevocation`](#révoquer-un-certificat) déclenche :

```hcl
path "pki/revoke"     { capabilities = ["update"] }
path "pki/crl/rotate" { capabilities = ["read"] }
```

Le droit `read` sur `crl/rotate` publie la révocation immédiatement : avec `auto_rebuild=true`, OpenBao ne reconstruit la CRL que périodiquement, donc le Job force un `crl/rotate` juste après la révocation. Nécessaire uniquement si vous révoquez via `SambaCertRevocation`.

Créez les tokens :

```bash
bao policy write samba-ces-sign ./sign.hcl && bao policy write samba-ces-prov ./prov.hcl
bao token create -policy=samba-ces-sign -period=768h -field=token \
  | kubectl -n <ns> create secret generic ces-bao --from-literal=token=/dev/stdin
bao token create -policy=samba-ces-prov -period=768h -field=token \
  | kubectl -n <ns> create secret generic ces-bao-prov --from-literal=token=/dev/stdin
```

Le token runtime ne peut que signer : même s'il fuite, il ne peut ni réécrire les règles d'émission ni lire la clé de la CA. Le token de provision n'est jamais présent dans le conteneur qui sert le trafic. Le token de révocation ne vit que le temps d'un Job. L'opérateur n'en lit aucun — le kubelet les monte.

:::danger[Un token qui signe un rôle de logon équivaut à un Domain Admin]
La liaison d'identité (CN, UPN, SID) est faite par le **serveur** d'enrôlement à partir du Kerberos authentifié, pas par le rôle CEL, qui signe le CSR tel quel. Quiconque détient un token pouvant signer un rôle de *logon* (`cel/sign/<role>` de scope `logon`/`logonsid`) peut, en appelant OpenBao en direct, forger un certificat d'ouverture de session pour **n'importe quelle identité, Administrator compris**. Règles :

- Un token par rôle, le plus étroit possible. Ne regroupez jamais un rôle de logon avec d'autres.
- Le token d'enrôlement KDC (`pkinit.caIssuance.tokenSecretRef`) doit être **séparé** et scopé à `cel/sign/kdc` seul ; réciproquement, `kdc` ne doit pas figurer dans le token runtime.
- Donnez au template de logon un **issuer dédié** (`templates[].issuerRef`) et ne publiez **que** cette CA dans NTAuth. Les ancres du KDC ne font alors confiance qu'à elle : un certificat signé par toute autre CA est rejeté au PKINIT quel que soit son SID.
- La révocation ne coupe pas le logon : le KDC ne vérifie pas la CRL au PKINIT. Le coupe-circuit immédiat d'une identité compromise est la **désactivation du compte**.
:::

En `bao`, les deux credentials dédiés que ces règles imposent — le token d'enrôlement KDC et l'issuer de logon :

```hcl
# kdc.hcl — token d'enrôlement KDC, scopé cel/sign/kdc SEUL (jamais dans le token runtime)
path "pki/cel/sign/kdc" { capabilities = ["update"] }
```

```bash
bao policy write samba-kdc-sign ./kdc.hcl
bao token create -policy=samba-kdc-sign -period=768h -field=token \
  | kubectl -n <ns> create secret generic kdc-bao --from-literal=token=/dev/stdin
# → SambaDomain.spec.pkinit.caIssuance.tokenSecretRef: { name: kdc-bao }

# Issuer de logon dédié, généré dans le mount PKI et publié SEUL dans NTAuth :
bao write pki/root/rotate/internal common_name="CORP Logon CA" issuer_name=logon
# → SambaCertEnrollment : templates[].issuerRef: logon   (scope logon/logonsid)
# → SambaTrustedCA (ntAuth: true) ne publiant QUE cette CA
```

### Authentification Kubernetes (sans token statique)

Plutôt qu'un token de signature statique dans le serveur d'enrôlement, mettez `spec.openbao.kubernetesAuth` : le runtime s'authentifie à OpenBao avec son ServiceAccount (auth method Kubernetes) et obtient un token de quelques minutes qu'il renouvelle. Le seul credential dans le pod est alors le JWT de ServiceAccount, et `tokenSecretRef` devient inutile pour le runtime.

```yaml
openbao:
  kubernetesAuth:  # path défaut : kubernetes
    role: samba-ces-runtime
    serviceAccountName: corp-ces-enroll
    audience: openbao
```

Donnez une audience **dédiée** (ici `openbao`, à poser aussi sur le rôle OpenBao) : le token de ServiceAccount projeté est alors refusé par l'API Kubernetes ; s'il fuit, il ne vaut que pour le login OpenBao. Donnez au ServiceAccount aucune RBAC.

Côté OpenBao : `bao auth enable kubernetes`, sa configuration (host/CA, reviewer avec `system:auth-delegator`), puis un rôle liant le ServiceAccount à la policy sign-only avec un TTL court :

```bash
bao write auth/kubernetes/role/samba-ces-runtime \
  bound_service_account_names=corp-ces-enroll bound_service_account_namespaces=<ns> \
  token_policies=samba-ces-runtime ttl=10m
```

### Audit des signatures

Activez l'audit OpenBao : chaque signature journalise l'identité du token et le serial émis. Avec `kubernetesAuth`, les signatures de logon légitimes portent toutes l'identité du ServiceAccount du serveur d'enrôlement. Une entrée d'audit `request.path = <mount>/cel/sign/<rôle de logon>` dont l'identité diffère de celle du serveur d'enrôlement signale une signature hors serveur — un usage direct du token : à alerter. Le serveur émet aussi, pour chaque certificat de logon, une ligne `ces SECURITY issued-logon-cert … serial=…` qui sert de corrélation par serial.

## Exemple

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
    provisionTokenSecretRef:  # optionnel : l'opérateur crée les rôles CEL
      name: ces-bao-prov
      key: token
  templates:
    - name: Machine  # scope: machine (défaut) — cert d'ordinateur
      role: server
    - name: User  # scope: user — cert utilisateur (CN + SAN UPN)
      role: user
      scope: user
  auth: mtls                  # mtls (certif. client) | kerberos (SPNEGO, autoenroll machine) | usernamePassword
  clientCASecretRef:  # requis pour mtls (vérifie les certs clients)
    name: enroll-client-ca
  tls:  # cert HTTPS du serveur (cert-manager)
    issuerRef:
      name: corp-ca
      kind: ClusterIssuer
  publishCA: true             # publie la CA émettrice dans NTAuth/root (SambaTrustedCA managé)
  autoenroll: true            # pose la GPO d'autoenrollment (SambaGroupPolicy managée)
```

## Champs de `spec`

| Champ | Défaut | Description |
| --- | --- | --- |
| `domainRef` | requis | Domaine de rattachement (realm, DNS). |
| `openbao.address` / `.mount` | requis | OpenBao/Vault et le montage PKI (`pki`). |
| `openbao.tokenSecretRef` | requis | Token **sign-only** monté au runtime (`cel/sign/<role>`). |
| `openbao.provisionTokenSecretRef` | — | Token de provision des rôles CEL, monté uniquement dans l'init. |
| `openbao.revokeTokenSecretRef` | — | Token de **révocation** (`update` sur `<mount>/revoke`), monté uniquement dans le Job d'une [`SambaCertRevocation`](#révoquer-un-certificat). Requis seulement pour révoquer. |
| `openbao.publicAddress` | — | URL OpenBao joignable par les clients (LB), pour le CDP (CRL) et l'AIA/OCSP embarqués dans chaque certificat. L'init active aussi l'auto-rebuild de la CRL. Sans elle, Windows juge le certificat « révocation inconnue » et rejette la chaîne. Voir [Révocation](#révocation-crl). |
| `templates[]` | requis | `name` (template Windows), `role` (rôle CEL `cel/sign/<role>`), `scope` (`machine` défaut \| `user` \| `logon` \| `logonsid`). |
| `auth` | `mtls` | Auth au serveur : `mtls` (certificat client), `kerberos` (SPNEGO — mode de l'autoenrollment machine Windows), `usernamePassword`. |
| `clientCASecretRef` / `clientCAKey` | — / `ca.crt` | CA validant les certs clients en `mtls`. |
| `kerberos.hostname` / `.manageDNS` | — / `true` | Pour `auth: kerberos` : FQDN atteint par les clients et hôte du SPN `HTTP/<hostname>`. L'opérateur provisionne le compte de service, le SPN, un Secret keytab et — sauf `manageDNS: false` — l'enregistrement DNS AD. |
| `tls.issuerRef` | requis | Issuer cert-manager du certificat HTTPS du serveur. |
| `serviceType` | `ClusterIP` | `ClusterIP`, `LoadBalancer` ou `NodePort`. Les membres Windows doivent atteindre le endpoint : exposez-le hors cluster. |
| `publishCA` | `true` | Publie la CA émettrice dans NTAuth/root via une [`SambaTrustedCA`](/fr/reference/trustedca/) managée. `false` pour ne pas la publier. |
| `autoenroll` | `true` | Pose la GPO d'autoenrollment **machine** via une [`SambaGroupPolicy`](/fr/reference/grouppolicy/) managée, liée à la racine du domaine. `false` pour ne pas la poser. |
| `certValiditySeconds` | `0` (= 30 j) | Durée de vie des certificats émis ; pilote à la fois la policy CEP annoncée à Windows et le rôle CEL. |
| `certRenewalSeconds` | — | Fenêtre de renouvellement anticipée (voir [Renouvellement](#renouvellement)). |

## Confiance TLS du point CEP

Le client d'autoenrollment contacte le CEP en **HTTPS** : il doit faire confiance à la CA qui signe le certificat TLS du serveur, c'est-à-dire celle de `spec.tls.issuerRef` — **distincte** de la CA d'émission OpenBao publiée par `publishCA`. Publiez cette CA dans le magasin racine des clients (un [`SambaTrustedCA`](/fr/reference/trustedca/) avec `rootStore: true`) ; sinon le client ne peut pas établir la connexion et aucun certificat n'est émis, sans erreur visible côté serveur.

## Statut

| Champ | Description |
| --- | --- |
| `cepEndpoint` | URL du service CEP (MS-XCEP) à enregistrer comme PolicyServer Windows. |
| `cesEndpoint` | URL du service CES (MS-WSTEP) contre lequel les membres s'enrôlent. |
| `caThumbprint` | SHA-256 de la CA émettrice publiée (si `publishCA`). |
| `conditions` | `Ready` quand le endpoint sert. |

Avec `spec.autoenroll`, la GPO managée pointe les membres sur ces URL automatiquement.

## Templates : scope machine ou user

`spec.templates[].scope` détermine comment le certificat est nommé et ses usages :

| scope | Sujet (CN) | SAN | EKU | Pour |
|---|---|---|---|---|
| `machine` | FQDN machine (`host.realm`) | DNS = FQDN | ServerAuth + ClientAuth | ordinateurs |
| `user` | sAMAccountName (`alice`) | otherName UPN (`alice@realm`) | ClientAuth seul | utilisateurs |
| `logon` | sAMAccountName | otherName UPN | ClientAuth + Smart Card Logon | logon par cert (sans mapping fort) |
| `logonsid` | sAMAccountName | otherName UPN | ClientAuth + Smart Card Logon | logon PKINIT — porte en plus le SID du compte |

Le serveur nomme le certificat depuis l'identité Kerberos authentifiée du client, jamais depuis le CSR (le CSR d'autoenroll est sans sujet par design). Pour un scope `user`/`logon`/`logonsid`, il construit le SAN UPN (otherName `1.3.6.1.4.1.311.20.2.3`) à partir du ticket.

Pour `logonsid`, le serveur stampe en plus le **SID** du compte (extension `szOID-NTDS-CA-SECURITY-EXT`), tiré du PAC du ticket Kerberos : c'est le *strong certificate mapping* (KB5014754) qu'exige le [logon PKINIT](/fr/reference/pkinit/). Un compte machine ne peut pas obtenir un certificat user/logon/logonsid, et inversement.

Quand le contexte WSTEP ne porte pas le template, le serveur le lit dans le CSR (extension `311.20.2` = nom, ou `311.21.7` = OID), faute de quoi l'enrôlement retomberait sur le rôle par défaut (machine).

## Révocation (CRL)

Windows vérifie la révocation de tout certificat de logon : s'il ne peut joindre une CRL, il juge la chaîne « révocation inconnue » (`CRYPT_E_NO_REVOCATION_CHECK`) et la rejette. CNDS câble les deux bouts dès que `openbao.publicAddress` est défini :

- **CDP dans chaque certificat.** Les rôles CEL embarquent une extension *cRLDistributionPoints* pointant sur `<publicAddress>/v1/<mount>/crl`.
- **AIA / OCSP dans chaque certificat.** Les rôles embarquent une extension *Authority Information Access* (`id-ad-ocsp`) pointant sur `<publicAddress>/v1/<mount>/ocsp` : le client vérifie la révocation par requête OCSP ponctuelle au lieu de télécharger toute la CRL. Le répondeur reflète une révocation immédiatement.
- **CRL fraîche.** L'init active l'auto-rebuild de la CRL (`config/crl auto_rebuild=true`) : une CRL OpenBao expire à 72 h sans régénération, après quoi Windows la rejette comme périmée.

Si le token de provision n'a pas `<mount>/config/*`, l'auto-rebuild est best-effort : l'init loggue un avertissement et continue (le CDP reste posé ; activez l'auto-rebuild hors-bande). Accordez `config/*` pour que l'opérateur le gère.

### Révoquer un certificat

Déclarez une `SambaCertRevocation` qui référence l'enrôlement et le numéro de série du certificat :

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaCertRevocation
metadata:
  name: revoke-poste-vole
  namespace: ad
spec:
  enrollmentRef:  # le SambaCertEnrollment dont la PKI a émis le cert
    name: corp-enroll
  serialNumber: "3f:2a:1c:..."         # série (forme colon-hex, cf. `bao list <mount>/certs`)
  reason: "poste volé"                  # note d'audit (OpenBao ne prend pas de code de raison)
```

L'opérateur ne parle jamais à OpenBao lui-même : il lance un Job court (image opérateur, mode `--revoke`) avec le token de révocation monté par le kubelet, qui appelle `<mount>/revoke`. OpenBao marque le certificat révoqué et, grâce à l'auto-rebuild, régénère la CRL que les clients voient via le CDP déjà embarqué. Aucune étape côté poste.

- **Prérequis** : `spec.openbao.revokeTokenSecretRef` défini sur le `SambaCertEnrollment` (token avec `update` sur `<mount>/revoke`) et l'auto-rebuild actif.
- **Statut** : `Ready=True` (raison `Revoked`) + `revocationTime` une fois révoqué.
- **Permanent et immuable** : `enrollmentRef` et `serialNumber` sont figés à la création. La révocation est définitive côté CA ; supprimer la `SambaCertRevocation` n'annule pas la révocation (ça efface seulement l'enregistrement). Re-révoquer une série déjà révoquée est sans effet.

## Autoenrollment (GPO)

Avec `spec.autoenroll: true` (défaut), l'opérateur crée une `SambaGroupPolicy` managée (`<name>-autoenroll`) liée à la racine du domaine, dont le contenu registre :

- active l'autoenrollment machine (`...\Cryptography\AutoEnrollment\AEPolicy = 7`) ;
- enregistre cet endpoint CEP comme PolicyServer Windows (`...\Cryptography\PolicyServers\{GUID}` : `URL`, `PolicyID`, `AuthFlags`, `Flags`). `AuthFlags` reflète `spec.auth` (ClientCertificate `0x8` pour mtls, Kerberos `0x2`, UsernamePassword `0x4`).

Les membres récupèrent la GPO (`gpupdate /force`) puis s'enrôlent automatiquement. Mettez `spec.autoenroll: false` pour ne pas poser la GPO.

`spec.autoenroll` pose l'autoenrollment **machine** (HKLM). Pour l'autoenrollment **utilisateur**, ajoutez une `SambaGroupPolicy` de classe USER (mêmes clés sous HKCU : `AEPolicy = 7` + le `PolicyServer` `{GUID}`), liée à la racine ou à l'OU des utilisateurs ; les certificats user s'enrôlent alors au logon.

## Renouvellement

Le renouvellement est géré par le moteur d'autoenrollment de Windows, via deux tâches planifiées distinctes (`\Microsoft\Windows\CertificateServicesClient\`) :

| Tâche | Contexte | Déclencheurs | Renouvelle |
|---|---|---|---|
| **SystemTask** | SYSTEM | boot + périodique (~horaire) | certificats machine — sans session |
| **UserTask** | session interactive | logon + périodique + événements | certificats user — pendant que l'utilisateur est connecté |

Quand le certificat atteint sa fenêtre de renouvellement — le plus tôt de 80 % de sa durée de vie, ou `spec.certRenewalSeconds` avant l'expiration — la tâche ré-émet un certificat frais (même sujet, nouveau numéro de série) via le serveur d'enrôlement, sans action manuelle. Le serveur étant sans état, un renouvellement suit exactement le même chemin qu'une émission.

Pour forcer un renouvellement : `certreq -enroll -q -cert <thumbprint> <Template>` (signé avec le certificat existant), ou `certutil [-user] -pulse` pour déclencher le moteur.

:::caution[Dépannage : `0x803d0005` / `KRB_AP_ERR_SKEW` à l'autoenrollment]
Un échec `Access denied (0x803d0005 WS_E_ENDPOINT_ACCESS_DENIED)` avec, côté serveur, `SPNEGO validation error: … KRB_AP_ERR_SKEW` signale un décalage d'horloge Kerberos (> 5 min) entre le membre et le serveur. Mettez membres et nœuds du cluster à l'heure (le DC sert le NTP, cf. [`SambaDomain`](/fr/reference/sambadomain/)). Un ticket obtenu pendant une dérive reste fautif après recalage : `klist purge` force un ticket frais. L'émission synchrone (`Get-Certificate`, `certreq … Renew`) passe dès que l'horloge est bonne ; l'autoenrollment asynchrone exige qu'elle tienne pendant tout le cycle du moteur.
:::

## Vérifier

Depuis une machine du domaine (qui utilise le contrôleur comme serveur DNS et fait confiance à la CA TLS du CEP), déclenchez l'autoenrollment et vérifiez le certificat émis :

```powershell
gpupdate /force          # récupère la GPO d'autoenrollment
certutil -pulse          # déclenche l'autoenrollment immédiatement
Get-ChildItem Cert:\LocalMachine\My | Format-List Subject, Issuer
# Subject = CN=<machine>.<realm> ; Issuer = la CA racine de la PKI OpenBao
```

Le certificat machine apparaît dans `LocalMachine\My`, chaîné à la CA racine OpenBao publiée. L'autoenrollment renouvelle automatiquement avant expiration.

Pour un certificat **utilisateur** (`scope: user`/`logon`/`logonsid`), l'enrôlement a lieu dans le contexte de l'utilisateur. Une demande directe au point CEP :

```powershell
Get-Certificate -Template Logon `
  -Url https://ces.corp.example.org:8443/CEP/service.svc/CEP `
  -CertStoreLocation Cert:\CurrentUser\My
# Status = Issued ; le certificat (EKU Client Authentication + Smart Card Logon) arrive dans CurrentUser\My
```

Le compte doit porter un `userPrincipalName` (il devient le SAN UPN du certificat) ; les templates `logon`/`logonsid` ajoutent l'EKU *Smart Card Logon*, et `logonsid` y stampe le SID du compte — le prérequis du [logon PKINIT](/fr/reference/pkinit/).
