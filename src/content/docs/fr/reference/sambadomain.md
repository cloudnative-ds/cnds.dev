---
title: "SambaDomain"
---

`SambaDomain` (`cnds.dev/v1alpha1`, nom court `sd`) décrit un domaine Active Directory et ses contrôleurs de domaine (DC). Un ou plusieurs DC se déclarent via `spec.dcs[]`.

Les opérations de cycle de vie — mise à niveau de l'image Samba, montée de niveau fonctionnel, ajout ou retrait de DC, changement de profil de sécurité, démontage — sont décrites dans [Cycle de vie & mises à niveau](/fr/lifecycle/).

## Exemple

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
      kind: ClusterIssuer
      name: my-ca
  storage:
    storageClassName: fast-block
    size: 2Gi
    reclaimPolicy: Retain
  network:
    dcAddressing: LoadBalancer
    dcServiceOverrides:
      - ordinal: 0
        annotations:
          lbipam.cilium.io/ips: 192.168.0.210
```

## Champs de `spec`

| Champ | Défaut | Description |
| --- | --- | --- |
| `realm` | requis | Realm en majuscules (`CORP.EXAMPLE.ORG`). La zone DNS AD est le realm en minuscules. **Immuable.** |
| `netbiosName` | requis | Nom NetBIOS du domaine, 15 caractères au plus, majuscules. **Immuable.** |
| `management` | `Detached` | `Detached` : l'opérateur ne gère que le cycle de vie des DC et n'écrit jamais dans l'annuaire. `Managed` : utilisateurs, groupes, OU et enregistrements DNS se déclarent en ressources Kubernetes. Transition possible **seulement** de `Managed` vers `Detached`. Voir [Modèle de sécurité](/fr/security/#modes-de-gestion). |
| `hibernation` | `false` | **Tout-ou-rien** : `true` hiberne le domaine entier — l'opérateur supprime les pods de **tous** les DC et conserve leurs PVC, Services et certificats ; `status.health` passe `Hibernated` et le domaine passe `Ready=False`/`Hibernated`. Retirer le champ réveille les DC depuis leurs volumes, sans reprovision ni rejoin. Ne cascade pas vers les composants membres. Voir [Hibernation](/fr/lifecycle/#hibernation). |
| `dcs[]` | un DC nommé `dc` | Jeux de DC (`DCSet`). Chaque entrée : `name` (label DNS, ≤13 car.), `count` (défaut 1), `roles[]` (épinglage FSMO, jeu `count==1` uniquement), `readOnly` (fait du jeu un **RODC dans ce domaine** — distinct de la ressource [`SambaDomainRO`](/fr/reference/rodc/) qui est un RODC *edge* d'un domaine externe), `placement`, `resources`, `storage` propres au jeu. Vide = un seul DC nommé `dc`. **7 DC maximum** tous jeux confondus. Voir [Plusieurs DC](#plusieurs-dc-multi-dc) et [Cycle de vie](/fr/lifecycle/#ajouter-des-controleurs-de-domaine-scale-up). |
| `restore` | — | Restaure le domaine depuis une sauvegarde à la provision (`backupRef`, `fromPVC` ou `fromS3`). Voir [SambaDomainBackup](/fr/reference/backup/). |
| `joinExisting` | — | Reprise *lift-and-shift* d'un AD Windows existant : au lieu de provisionner un nouveau domaine, les DC **joignent** la forêt Windows puis en reprennent les rôles (FSMO). Voir [Migration](/fr/migration/). |
| `pkinit.enabled` | `false` | Active le login par certificat (PKINIT). Voir [Login par certificat](/fr/reference/pkinit/). |
| `image` | image par défaut de l'opérateur | Image du DC, référencée par digest. Elle doit seulement fournir Samba (`samba-dc`, `ldb-tools`) : l'agent est injecté. |
| `storage.storageClassName` | classe par défaut | Classe bloc `ReadWriteOnce`. Pas de RWX : les bases de Samba ne le supportent pas. |
| `storage.size` | `2Gi` | Taille du volume de chaque DC. |
| `storage.reclaimPolicy` | `Retain` | `Retain` garde le volume et le Secret administrateur généré à la suppression ; `Delete` les supprime. |
| `storage.annotations` | — | Annotations posées sur la PVC de chaque DC (p. ex. sélection d'un pool de stockage par le provisionneur). |
| `adminPasswordSecretRef` | généré | `{name, key}` du mot de passe Administrator, utilisé **une seule fois** à la provision. Absent : l'opérateur crée `<nom>-admin` (clé `password`) sans pouvoir le relire. Voir [Modèle de sécurité](/fr/security/). |
| `tls.issuerRef` | requis | `{name, kind: Issuer\|ClusterIssuer, group}` de l'émetteur cert-manager des certificats LDAPS. |
| `dns.forwarders` | DNS du cluster | Serveurs qui reçoivent les requêtes hors zone AD. |
| `dns.backend` | `internal` | Serveur DNS du DC : `internal` (DNS intégré de Samba) ou `bind9` (BIND9 + module DLZ Samba). `internal` n'a qu'un forwarder **global** ; `bind9` ajoute le **forward conditionnel par zone** (`dns.conditionalForwarders`), nécessaire pour résoudre une autre forêt AD (les enregistrements `_msdcs` d'un domaine approuvé) **sans boucle de forward**. Passer à `bind9` lance `samba_upgradedns --dns-backend=BIND9_DLZ` et sert la zone AD depuis `named` ; l'image DC doit embarquer `named` et le module DLZ (`samba-dc:bind9dlz` ou plus récent). |
| `dns.conditionalForwarders[]` | — | `{zone, servers[]}` : chaque entrée résout une zone précise (la forêt approuvée et ses DC) via ses propres serveurs, laissant les autres requêtes au forwarder global — donc **pas de boucle**. Exige `dns.backend: bind9`. Requis pour un [`SambaTrust`](/fr/reference/trust/). |
| `network.dcAddressing` | `LoadBalancer` | `LoadBalancer` ou `ClusterIP`. Le DC enregistre l'adresse de son Service dans la zone AD. |
| `network.dcService` | — | `annotations`, `labels`, `loadBalancerClass` appliqués au Service de chaque DC. Voir [DNS du domaine](/fr/dns/#fixer-lip-du-dc). |
| `network.dcServiceOverrides[]` | — | `{ordinal, annotations, labels}` pour le Service d'un DC précis, par exemple pour fixer son IP. |
| `functionalLevel` | défaut samba-tool (2008_R2) | Niveau fonctionnel AD du domaine : `2008_R2`, `2012`, `2012_R2` ou `2016`. À la création, l'opérateur provisionne au niveau le plus proche que `samba-tool domain provision` accepte (2008_R2 ou 2016) puis, si la cible est plus haute, **monte** le domaine vivant (schemaupgrade + functionalprep + level raise sur le maître de schéma) une fois que **tous les DC** annoncent la cible. **Montable uniquement** : AD ne sait pas abaisser un niveau, une valeur inférieure est rejetée. La montée est **irréversible** et met en pause les actions destructrices (éviction, scale-down) le temps du rolling (condition `RaisingFunctionalLevel`). `status.functionalLevel` donne le niveau courant. |
| `security.profile` | `Hardened` | `Hardened` ou `Compatible`. Voir ci-dessous. |
| `security.overrides` | — | Paramètres `smb.conf` `[global]` explicites, appliqués par-dessus le profil. |
| `security.kerberos` | défauts Samba | Politique de **durée de vie des tickets Kerberos** du KDC (volet « ticket » de la default domain policy, à côté de `passwordPolicy`). Champs en **heures** : `ticketLifetimeHours` (TGT, défaut Samba 10 h), `serviceTicketLifetimeHours`, `renewalLifetimeHours` (défaut 24 h). Un champ absent/0 laisse le défaut Samba. Écrits en `smb.conf` (`kdc:user/service ticket lifetime`, `kdc:renewal lifetime`). *Note : une GPO Kerberos Policy sur le domaine écraserait ces valeurs — l'opérateur n'en pose aucune.* |
| `scheduling` | — | `nodeSelector`, `affinity`, `tolerations`, `priorityClassName` et **`runtimeClassName`** du pod DC. `runtimeClassName` sélectionne le runtime de conteneur — p. ex. une RuntimeClass **Kata** pour une isolation niveau VM du DC. Un défaut par type de pod est aussi posable côté opérateur via `podDefaults.<type>.runtimeClassName` ([install](/fr/install/)) ; la valeur de la CR l'emporte. |
| `resources` | — | Requêtes et limites du conteneur DC. |

### Profil de sécurité

`Hardened` impose :

| Effet | Paramètre |
| --- | --- |
| SMB 3.1.1 minimum | `server min protocol = SMB3_11` |
| Signature SMB obligatoire | `server signing = mandatory` |
| Chiffrement SMB obligatoire | `server smb encrypt = required` |
| NTLM refusé, Kerberos seul | `ntlm auth = disabled` |
| Bind LDAP simple en clair refusé | `ldap server require strong auth = yes` |
| Pas d'énumération anonyme | `restrict anonymous = 2` |
| Pas de NetBIOS | `disable netbios = yes`, `smb ports = 445` |
| Chiffrements Kerberos forts uniquement | `kerberos encryption types = strong` |

`Compatible` garde les défauts de Samba.

:::caution[Applications LDAP en Hardened]
`ntlm auth = disabled` refuse aussi les **binds LDAP simples, même sur LDAPS** : Samba vérifie leur mot de passe par NTLM. Une application qui s'authentifie par bind simple (DN + mot de passe) doit :

- passer en Kerberos (SASL GSSAPI) sur LDAPS avec liaison de canal TLS, par exemple `LDAPSASL_CBINDING=tls-endpoint ldapsearch -O maxssf=0 -Y GSSAPI -H ldaps://…` ;
- ou déclarer `security.overrides: {ntlm auth: ntlmv2-only}`. Le domaine lève alors `SecurityProfileWeakened`.

Sur LDAPS, Samba refuse aussi une couche de signature SASL par-dessus TLS (`Sign or Seal are not allowed if TLS is used`) : utilisez `maxssf=0`.
:::

Un override qui contredit `Hardened` est appliqué, mais il lève la condition `SecurityProfileWeakened` avec le nom du paramètre et émet un Event `Warning`. Ces paramètres sont gérés par l'opérateur et ne peuvent pas être surchargés : `realm`, `workgroup`, `netbios name`, `server role`, `acl_xattr:security_acl_name`, `rpc server port:drsuapi`, `rpc server dynamic port range`, `dns update command`, `dns forwarder`, `tls *`, `idmap_ldb:use rfc2307`. Les surcharger donne `Ready=False`, raison `InvalidConfiguration`.

## Plusieurs DC (multi-DC)

`spec.dcs[]` déclare un ou plusieurs **jeux de DC**. Omis, le domaine a un seul DC nommé `dc` (pods `corp-dc-0`). Pour plusieurs DC :

```yaml
spec:
  realm: CORP.EXAMPLE.ORG
  netbiosName: CORP
  tls:
    issuerRef:
      kind: ClusterIssuer
      name: my-ca
  dcs:
    - name: dc                 # jeu "dc" : 2 DC → corp-dc-0, corp-dc-1
      count: 2
      storage:
        storageClassName: fast-block
        size: 4Gi
      placement:               # optionnel ; sinon anti-affinité souple par défaut
        topologySpreadConstraints:
          - maxSkew: 1
            topologyKey: kubernetes.io/hostname
            whenUnsatisfiable: ScheduleAnyway
            labelSelector:
              matchLabels:
                cnds.dev/dc-set: dc
    - name: edge                # jeu "edge" : 1 DC → corp-edge-0
      count: 1
      roles: [pdc, rid]         # épingle ces rôles FSMO sur corp-edge-0
```

- `count` DC par jeu ; **7 maximum** tous jeux confondus. Chaque jeu a ses propres `placement`, `resources`, `storage`.

La répartition des DC se fait par placement Kubernetes (`scheduling` et `dcs[].placement` : `nodeSelector`, `affinity`, `tolerations`, `topologySpreadConstraints`). Les **sites AD** (*Sites and Services*) se déclarent avec [`SambaSite`](/fr/reference/site/) (sites + sous-réseaux) ; `dcs[].site` place les DC d'un jeu dans un site nommé, pour un DC-Locator *site-aware*. Sans `site`, les DC vivent dans le site par défaut `Default-First-Site-Name` — où le **premier** DC (celui qui provisionne) reste toujours.
- `roles[]` **épingle** des rôles FSMO (`schema`, `naming`, `pdc`, `rid`, `infrastructure`, `domaindns`, `forestdns`) sur le DC local-0 du jeu — uniquement si `count==1`. Non épinglés, les rôles sont répartis de façon déterministe. L'épinglage FSMO n'opère qu'en mode **Managed**.
- Le join, la barrière de réplication, le scale-up/down et le transfert FSMO sont détaillés dans [Cycle de vie & mises à niveau](/fr/lifecycle/#ajouter-des-controleurs-de-domaine-scale-up).

:::note[Latence du join multi-DC]
L'ajout d'un DC réplique la base via **DRS/RPC** et peut prendre du temps (selon le volume). L'agent épingle le `kinit` du join sur **TCP** vers le DC source — l'UDP vers un Service LoadBalancer est un trou noir en cluster. Le réseau doit laisser passer le trafic **pod → Service du DC** sur tous les ports Samba, **RPC compris** (135 + la plage `drsuapi`/dynamique épinglée) ; sur un cloud qui filtre par IP source (p. ex. l'*source/dest check* d'AWS), il faut autoriser le CIDR des pods à atteindre le Service. Un join lent ou en échec est **retenté** automatiquement.
:::

Les configurations suivantes sont refusées (`Ready=False`) : noms de jeux dupliqués, rôle épinglé sur un jeu `count>1`, rôle épinglé deux fois, rôle inconnu, ou total supérieur à 7 DC.

## Niveau fonctionnel

`spec.functionalLevel` fixe le niveau fonctionnel AD du domaine (`2008_R2`, `2012`, `2012_R2`, `2016`). Il sert à la fois à la **création** et à la **montée** d'un domaine existant.

### À la création

L'opérateur provisionne au niveau le plus proche que `samba-tool domain provision` accepte — **2008_R2** ou **2016** — puis, si la cible est 2012/2012_R2, **monte** le domaine jusqu'à elle. Dans tous les cas vous obtenez un domaine au niveau demandé, sans manipulation.

### Monter un domaine existant

Augmentez simplement `spec.functionalLevel` :

```bash
kubectl patch sambadomain corp --type=merge -p '{"spec":{"functionalLevel":"2016"}}'
```

L'opérateur orchestre alors :

1. **Rolling de tous les DC** — le `smb.conf` de chaque DC est re-rendu avec `ad dc functional level = <cible>` ; les pods DC redémarrent **un par un** (le suivant n'est touché qu'une fois le précédent `Ready`) pour annoncer la cible.
2. **Barrière** — le maître de schéma ne monte le domaine que lorsque **tous** les DC annoncent au moins la cible (lu dans l'annuaire via `Lowest function level of a DC`). Un DC pas encore roulé bloque la montée, pas l'inverse.
3. **Montée** — sur le maître de schéma : `samba-tool domain schemaupgrade` + `functionalprep` + `domain level raise` (les trois sont idempotents).

:::caution[Irréversible]
AD **ne sait pas abaisser** un niveau fonctionnel. La montée est **définitive** : une fois à 2016, on ne redescend pas. Demander un `functionalLevel` **inférieur** au niveau courant est refusé — la condition `RaisingFunctionalLevel` passe `DowngradeRejected` et rien n'est tenté.
:::

Pendant la montée (condition `RaisingFunctionalLevel = True`), l'opérateur suspend l'éviction d'un DC mort et le scale-down gracieux : aucun DC n'est retiré pendant le rolling, et ces actions reprennent une fois la cible atteinte. Ne supprimez pas non plus un pod DC à la main pendant une montée.

### Suivi

- `status.functionalLevel` : le niveau **courant** du domaine (lu dans l'annuaire). Il monte vers `spec.functionalLevel` une fois le rolling terminé.
- Condition `RaisingFunctionalLevel` : `True`/`Raising` pendant la montée, `False`/`AtTarget` une fois atteint, `False`/`DowngradeRejected` si on a demandé moins.

## Migration d'un AD Windows (`joinExisting`)

`spec.joinExisting` fait basculer la provision en mode **reprise** : plutôt que de créer un domaine neuf, les DC **joignent** une forêt Active Directory Windows existante, répliquent l'annuaire, puis en reprennent les rôles FSMO (*lift-and-shift*). Le détail de la procédure (pré-requis, Secret de join, reprise des rôles, retrait des anciens DC) est décrit dans [Migration](/fr/migration/).

## Politique de mot de passe

### Délégation vers les groupes builtin

Par défaut l'opérateur n'écrit jamais hors de `OU=cnds`. `spec.directory.allowedBuiltinGroups` — **vide par défaut** — est l'allowlist des groupes builtin (`Domain Admins`, `Backup Operators`, `GPO Creator Owners`…) qu'un [`SambaGroup`](/fr/reference/group/) peut **rejoindre** via son `memberOf`. Sans entrée ici, aucun groupe ne peut cibler un builtin. L'opérateur ne gère que l'appartenance du groupe managé dans le builtin (son DN), jamais les autres membres ni les ACL.

```yaml
spec:
  directory:
    rootOU: cnds
    allowedBuiltinGroups:
      - Domain Admins        # un SambaGroup peut alors déclarer memberOf: [Domain Admins]
```

`spec.passwordPolicy` fixe la **politique de mot de passe et de verrouillage par défaut du domaine** (`samba-tool domain passwordsettings`), en mode **`Managed`**. Chaque champ est **optionnel** : seul ce qui est posé est imposé, le reste garde la valeur courante de Samba. Pour des politiques **fines par utilisateur/groupe** (PSO), voir la CRD dédiée [`SambaPasswordPolicy`](/fr/reference/directory/#sambapasswordpolicy-pso-politique-de-mot-de-passe-fine).

```yaml
spec:
  passwordPolicy:
    minLength: 12
    complexity: true
    historyLength: 24
    minAgeDays: 1
    maxAgeDays: 90              # 0 = n'expire jamais
    lockoutThreshold: 5        # 0 = pas de verrouillage
    lockoutDurationMinutes: 30
    lockoutResetMinutes: 30
```

| Champ | `samba-tool` | Sens |
| --- | --- | --- |
| `minLength` | `--min-pwd-length` | Longueur minimale (caractères). |
| `complexity` | `--complexity` | Exige les règles de complexité AD. |
| `historyLength` | `--history-length` | Mots de passe mémorisés (non réutilisables). |
| `minAgeDays` | `--min-pwd-age` | Âge minimal avant changement (jours). |
| `maxAgeDays` | `--max-pwd-age` | Âge maximal avant expiration (jours ; **0 = jamais**). |
| `lockoutThreshold` | `--account-lockout-threshold` | Échecs avant verrouillage (**0 = désactivé**). |
| `lockoutDurationMinutes` | `--account-lockout-duration` | Durée de verrouillage (minutes). |
| `lockoutResetMinutes` | `--reset-account-lockout-after` | Fenêtre de remise à zéro du compteur (minutes). |

L'agent (sur le **PDC**, seul rédacteur) lit l'état courant et n'écrit **que** les champs qui diffèrent, puis re-vérifie à chaque resync (correction de dérive). En `Detached`, la politique est laissée à l'admin (RSAT).

## `status`

| Champ | Description |
| --- | --- |
| `domainSID` | SID du domaine, fixé à la provision et jamais modifié. |
| `functionalLevel` | Niveau fonctionnel AD **courant** du domaine, lu dans l'annuaire. Monte vers `spec.functionalLevel` quand tous les DC ont roulé. |
| `health` | Santé agrégée du domaine : `OK`, `Degraded`, `Critical` ou `Unknown`. `healthMessage` donne le détail (p. ex. quel DC est down). Distinct de `Ready` : un domaine servi mais avec un DC en moins est `Ready=True` / `health=Degraded`. |
| `healthMessage` | Texte lisible expliquant `health`. |
| `domainControllers[]` | Correspondance k8s ↔ AD par DC : `name` (le **Pod**, p. ex. `corp-dc-0`), `netbiosName` (p. ex. `DC-0`), `hostname` (dNSHostName), `ready`, `provisioned` (le DC a bien été provisionné/joint — jamais remis à zéro), `address` (adresse enregistrée), `reachable` (l'API de statut de l'agent répond), `fsmoRoles` (donc quel Pod porte quel rôle). Voir [Nommage et identité AD](/fr/naming-identity/). |
| `dns.nameservers` | Adresses à utiliser comme serveur DNS (postes, `dnsConfig` des pods). |
| `dns.coreDNSStub` | Bloc de renvoi conditionnel à ajouter vous-même à un CoreDNS, si vous le souhaitez. |
| `conditions` | Voir ci-dessous. |

### Conditions

| Type | Signification |
| --- | --- |
| `Ready` | Tous les DC servent les clients. Raisons d'attente : `WaitingForAddress`, `WaitingForCertificate`, `WaitingForPod`, `RestartingToApplyChanges`, `AdminSecretMissing`, `InvalidConfiguration`, `LifecycleError`. |
| `Provisioned` | Le domaine existe sur le volume du premier DC. |
| `DataLoss` | Le volume du dernier DC a disparu après la provision. L'opérateur **ne reprovisionne jamais** : [restaurez une sauvegarde](/fr/reference/backup/#restauration). |
| `SecurityProfileWeakened` | Un override affaiblit le profil `Hardened` ; le message liste les paramètres. |
| `RaisingFunctionalLevel` | `True`/`Raising` pendant une montée de niveau fonctionnel (les actions destructrices sont en pause) ; `False`/`AtTarget` une fois atteint ; `False`/`DowngradeRejected` si on demande un niveau inférieur. |
| `DNSRegistered` | Chaque DC résout-il ses propres enregistrements (A sur l'adresse de Service, SRV `_ldap._tcp` qui le nomme) : `True`/`DNSRegistered` ok ; `False`/`DNSRegistrationFailed` (échec soutenu, message = le DC et la cause) ; `Unknown`/`DNSChecking` (fenêtre de grâce après démarrage). **Séparé de `Ready`** : un souci DNS est visible sans sortir le DC du Service. |

## Objets créés

Pour un domaine `corp` :

| Objet | Nom | Rôle |
| --- | --- | --- |
| Pod | `corp-dc-0` | Le DC. Hostname `dc-0`, sans privilège (7 capabilities). Conteneur d'init `install-agent` (agent CNDS depuis l'image de l'opérateur), conteneur `samba` lancé par l'agent. |
| PersistentVolumeClaim | `corp-dc-0` | `/var/lib/samba` : base, configuration, SYSVOL. |
| Service | `corp-dc-0` | Adresse stable du DC, enregistrée dans la zone AD. |
| Service | `corp` | Point d'entrée ClusterIP vers les DC prêts. |
| ConfigMap | `corp-dc-0-config` | `smb.conf` généré. |
| Certificate / Secret | `corp-dc-0` / `corp-dc-0-tls` | Certificat LDAPS (SAN : `dc-0.<zone>`, `<zone>`, noms de Services, adresse). |
| Secret | `corp-admin` | Mot de passe Administrator, s'il est généré. |
| PodDisruptionBudget | `corp-dc-pdb` | **Multi-DC seulement** : `maxUnavailable=1` — un drain ne descend qu'un DC à la fois. Absent (et supprimé) en single-DC. |

Le nom du domaine est plafonné à **13 caractères** car il préfixe tous ces objets (noms de Service ≤ 63) — voir [Nommage et identité AD](/fr/naming-identity/).

## Cycle de vie

Résumé ; le détail (upgrade de version, montée de niveau fonctionnel, scale up/down, teardown) est dans [Cycle de vie & mises à niveau](/fr/lifecycle/).

- **Création** : l'opérateur attend l'adresse du Service, puis le certificat, puis démarre le DC racine et provisionne le domaine **une seule fois** ; les DC suivants **joignent** le domaine l'un après l'autre. Un marqueur sur le volume et `status.domainSID` empêchent toute seconde provision.
- **Redémarrage du pod** : même identité, même volume, ni provision ni join.
- **Changement de configuration, d'image ou de certificat** : les pods DC sont recréés **un par un** pour l'appliquer (levier `spec-hash`). Multi-DC : le domaine reste servi ; mono-DC : brève coupure.
- **Volume existant** (domaine recréé avec `Retain`) : le domaine du volume est repris tel quel.
- **Suppression** : finalizer ; pods, Services, ConfigMap et certificat sont supprimés ; le volume et le Secret admin suivent `reclaimPolicy`.
