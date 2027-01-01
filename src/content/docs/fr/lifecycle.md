---
title: "Cycle de vie & mises à niveau"
---

L'opérateur fait évoluer un domaine **en service** : version de Samba, niveau fonctionnel AD, ajout et retrait de contrôleurs (DC), profil de sécurité, et démontage. Ces opérations sont **déclaratives** — vous éditez le `SambaDomain` — sauf l'éviction d'un DC mort et le démontage, décrits plus bas.

## Comment les changements s'appliquent

L'opérateur gère chaque DC comme un Pod dédié avec son PVC et son Service, pour piloter chaque contrôleur individuellement. Trois mécanismes gouvernent les opérations qui suivent :

- **L'opérateur n'exécute aucune commande dans un DC et ne détient aucune crédential AD.** Il observe chaque DC via une API HTTP en lecture seule servie par l'agent in-pod, et déclenche les actions d'annuaire destructrices en posant des annotations auxquelles l'agent réagit. Voir le [Modèle de sécurité](/fr/security/).
- **Le redémarrage d'un DC a un seul déclencheur.** Le pod porte une annotation `cnds.dev/spec-hash` qui résume sa configuration (spec du pod, `smb.conf`, révision du certificat TLS). Quand un champ entrant dans ce hash change — image, profil de sécurité, niveau fonctionnel revendiqué, renouvellement de certificat — l'opérateur supprime et recrée le pod (même nom, même PVC, même identité AD). Le volume persiste : le DC redémarre sans reprovision ni rejoin.
- **Un seul DC est traité à la fois.** La boucle de réconciliation parcourt les DC dans l'ordre et s'arrête au premier qui n'est pas `Ready`. Une mise à niveau par redémarrage est donc un rolling séquentiel : le DC suivant n'est touché qu'une fois le précédent revenu prêt — et, pour un DC joint, la réplication convergée. Un domaine multi-DC reste servi pendant l'opération ; un domaine mono-DC subit une coupure le temps du redémarrage.

:::tip[Épinglez les images par digest]
Référencez `spec.image` par digest (`…@sha256:…`), pas par tag mutable : le digest garantit qu'un rolling applique l'image voulue et qu'un redémarrage ne tire pas une image différente.
:::

## Mettre à niveau la version de Samba

La version de Samba est une propriété de l'image du DC ; il n'y a pas de champ « version » séparé. Changez l'image pour mettre Samba à niveau :

```bash
kubectl patch sambadomain corp --type=merge \
  -p '{"spec":{"image":"icr.example.org/cnds/dc@sha256:<nouveau-digest>"}}'
```

- `spec.image` entre dans le `spec-hash` : chaque DC est recréé avec la nouvelle image, un par un (le suivant attend que le précédent soit `Ready`). Le PVC persiste, le DC redémarre sur sa base existante.
- **Multi-DC** : rolling séquentiel, le domaine reste servi par les survivants via le Service `corp`. **Mono-DC** : brève coupure.
- La version effective de chaque DC est exposée par l'agent in-pod (API `/status`, champ `sambaVersion`) ; elle n'apparaît pas dans `status.domainControllers[]`.

### Garde-fou anti-saut de version

Au démarrage, Samba met à niveau sa base de façon **irréversible**. L'agent garde donc chaque DC avant de lancer le démon : il compare la version du binaire à celle que le volume a fait tourner en dernier (un marqueur sur le PVC) et refuse de démarrer sur :

- un **saut d'au moins deux releases** (ex. `4.20` → `4.22`) ;
- une **montée de version majeure** (ex. `4.x` → `5.x`) ;
- un **downgrade** (base non rétro-compatible).

Un **patch** (`4.21.3` → `4.21.7`) ou **une release de plus** (`4.20` → `4.21`) passent — c'est le rolling normal. Quand c'est bloqué, le DC reste `Ready=False` avec le motif (base vs binaire).

Deux options :

- **Monter une release à la fois** : `4.20` → `4.21` → `4.22`.
- **Pour un gros saut assumé**, après lecture des release notes de toutes les versions traversées, forcer avec une annotation :
  ```bash
  kubectl annotate sambadomain corp cnds.dev/allow-version-skip=true
  ```
  Retirez-la une fois la montée faite. Sans forcer, la méthode recommandée par Samba pour un saut majeur est d'**ajouter un DC sur la version cible puis de démoter l'ancien** ([scale up](#ajouter-des-controleurs-de-domaine-scale-up) / [scale down](#retirer-des-controleurs-de-domaine-scale-down)).

La montée de version et la montée de niveau fonctionnel sont indépendantes : un upgrade d'image n'est pas bloqué par le niveau fonctionnel. Vérifiez la réplication (`status.domainControllers[].reachable`, condition `Ready`) entre deux étapes.

## Monter le niveau fonctionnel

`spec.functionalLevel` ∈ `2008_R2` · `2012` · `2012_R2` · `2016` (vide = défaut samba-tool, `2008_R2`). Il sert à la création et à la montée d'un domaine existant. AD ne sait pas abaisser un niveau : seule la montée est possible.

### À la création

`samba-tool domain provision` n'accepte que certains niveaux (`2008_R2` ou `2016`). L'opérateur provisionne au niveau provisionnable le plus proche, puis, si la cible est `2012`/`2012_R2`, monte le domaine jusqu'à elle. Vous obtenez le niveau demandé sans manipulation.

### Monter un domaine existant

```bash
kubectl patch sambadomain corp --type=merge -p '{"spec":{"functionalLevel":"2016"}}'
```

L'opérateur orchestre, dans cet ordre :

1. **Revendication par rolling** — chaque DC voit son `smb.conf` re-rendu avec `ad dc functional level = <cible>` ; étant dans le `spec-hash`, les DC redémarrent un par un pour annoncer la cible.
2. **Barrière « plus bas DC ≥ cible »** — l'agent du maître de schéma lit le niveau réel dans l'annuaire (`samba-tool domain level show`, qui reporte le niveau du DC le plus bas) et n'enclenche la montée que lorsque tous les DC annoncent au moins la cible. Un DC pas encore roulé bloque la montée.
3. **Montée en ligne** — sur le maître de schéma uniquement, trois étapes idempotentes :
   ```
   samba-tool domain schemaupgrade --schema=2019
   samba-tool domain functionalprep --function-level=<cible>
   samba-tool domain level raise --domain-level=<cible> --forest-level=<cible>
   ```
   Le domaine et la forêt sont montés ensemble. C'est une opération d'annuaire en ligne, sans redémarrage : seule la revendication de l'étape 1 a redémarré les DC.

### Suivi

| Élément | Signification |
| --- | --- |
| `status.functionalLevel` | Niveau courant lu dans l'annuaire. Monte vers `spec.functionalLevel` une fois tous les DC roulés. |
| Condition `RaisingFunctionalLevel` | `True`/`Raising` pendant la montée ; `False`/`AtTarget` une fois atteint ; `False`/`DowngradeRejected` si on demande un niveau inférieur. |

:::caution[La montée est irréversible]
AD ne redescend pas de niveau fonctionnel. Demander un niveau inférieur au courant est refusé (`RaisingFunctionalLevel = DowngradeRejected`) sans rien tenter.

Tant que `RaisingFunctionalLevel = True`, l'opérateur suspend l'éviction d'un DC mort et le scale-down gracieux : retirer un DC pendant le rolling abaisserait le plancher. Ne supprimez pas non plus un pod DC à la main pendant une montée. Tout reprend une fois la cible atteinte.
:::

## Ajouter des contrôleurs de domaine (scale up)

Le multi-DC se déclare via `spec.dcs[]`, une liste de jeux de DC (`DCSet`). `spec.dcs` vide = un DC par défaut nommé `dc` (`rdc` pour un domaine restauré). Total plafonné à **7 DC**, tous jeux confondus.

Pour la haute disponibilité, prévoyez au moins 2 DC : un `PodDisruptionBudget` (`<domaine>-dc-pdb`, `maxUnavailable=1`, posé dès que le domaine est multi-DC) garantit qu'un seul DC est indisponible à la fois, donc le domaine reste servi pendant un rolling ou une panne de nœud. Un domaine mono-DC n'a pas de HA.

```yaml
spec:
  dcs:
    - name: dc                 # label DNS, ≤13 car. (le NetBIOS est <NAME>-<n> en majuscules)
      count: 2                 # 2 DC dans ce jeu : dc-0, dc-1
      placement:               # optionnel : nodeSelector/affinity/tolerations/topologySpread/networks
        topologySpreadConstraints: [...]
    - name: edge
      count: 1
      roles: [pdc, rid]        # épingler des rôles FSMO — jeu count==1 uniquement
      storage:
        storageClassName: fast-block
        size: 4Gi
```

Pour scale up : augmentez le `count` d'un jeu, ou ajoutez un `DCSet`.

- **Join séquentiel** — le DC racine (index global 0) provisionne ; chaque DC supplémentaire joint le domaine une fois le précédent prêt. Le nouveau pod résout le DNS via le DC racine (seed), puis l'agent fait un join Kerberos (`kinit Administrator@REALM`, le profil `Hardened` interdisant NTLM, puis `samba-tool domain join … --use-kerberos=required`). Le mot de passe admin reste dans le pod.
- **DNS** — le join enregistre d'abord l'IP du pod ; l'agent la remplace par l'adresse du Service (`net ads dns register`), stable, comme à la provision.
- **Barrière de réplication** — un DC joint porte une *readiness gate* `cnds.dev/replicated` : il reste hors du Service round-robin tant que `samba-tool drs showrepl` n'est pas convergé (condition `Ready=False`/`ReplicationConverging`). Un DC qui rattrape son retard ne reçoit pas de trafic.
- **Additif, zéro coupure** — les DC existants ne sont pas touchés ; le domaine reste servi.

### Rôles FSMO

Les sept rôles plaçables sont `schema`, `naming`, `pdc`, `rid`, `infrastructure`, `domaindns`, `forestdns`. Par défaut ils sont répartis de façon déterministe entre les DC ; `spec.dcs[].roles[]` épingle un rôle sur le DC local-0 d'un jeu (jeu `count==1` obligatoire). Chaque agent calcule le même plan et tire vers lui les rôles qui lui reviennent par `samba-tool fsmo transfer` (les deux rôles DNS basculent en `fsmo seize --force` quand un transfert bute sur `LDAP_INSUFFICIENT_ACCESS`). La convergence se rejoue chaque minute.

Le placement FSMO par transfert exige l'accès annuaire : il ne tourne que sur les DC en mode `Managed`. En `Detached`, l'opérateur ne touche pas aux rôles.

`status.domainControllers[]` donne, par DC : `name` (le Pod), `hostname` (dNSHostName), `netbiosName`, `ready`, `provisioned`, `address`, `fsmoRoles` (lu en direct), `reachable`. Les pods portent aussi des labels `fsmo.cnds.dev/<role>=true`. Voir [Nommage et identité AD](/fr/naming-identity/).

**Validation** (refus avec `Ready=False`) : noms de jeux dupliqués, rôle épinglé sur un jeu `count>1`, rôle épinglé deux fois, rôle inconnu, total > 7.

## Retirer des contrôleurs de domaine (scale down)

Il n'y a jamais d'auto-démotion : `samba-tool domain demote` exige des droits Domain-Admin que le compte machine du pod n'a pas, et aucune crédential admin n'est livrée aux DC. Deux chemins :

### Scale-down gracieux (déclaratif)

Baissez le `count` d'un jeu ou retirez un `DCSet`. L'opérateur traite un DC excédentaire à la fois :

1. **Transfert des rôles FSMO** vers un survivant pendant que le DC sortant est encore vivant (gracieux). Le domaine affiche `Ready=False`/`ScalingDown` tant que le DC sortant détient un rôle.
2. Une fois le DC sans rôle, l'opérateur le passe au flux d'éviction (il pose lui-même les annotations ci-dessous) ; un survivant nettoie ses métadonnées AD localement contre `sam.ldb` — le seul mécanisme qui n'exige ni crédential admin ni authentification élevée.

### Éviction d'un DC mort (annotation, manuel)

Pour retirer un DC qui ne reviendra pas (nœud perdu, volume détruit), réduisez **d'abord** le jeu/`count` pour que ce DC ne soit plus désiré (sinon la boucle le recrée), puis posez les deux annotations sur le `SambaDomain` :

```bash
kubectl annotate sambadomain corp \
  cnds.dev/evict-dc=corp-dc-2 \
  cnds.dev/evict-confirm=yes-i-really-mean-it
```

- **Garde-fous** : l'opérateur n'agit que si `evict-confirm` vaut exactement `yes-i-really-mean-it` et que la cible n'est plus un DC désiré. Il supprime d'abord le pod cible (pour qu'un DC vivant ne re-réplique pas son objet serveur), puis procède.
- **Côté survivant** : seul l'agent du DC `-0` agit, et il refuse de s'évincer lui-même. Il refuse aussi d'évincer un nom dont le set n'est pas déclaré dans `spec.dcs` : `remove-other-dead-server` étant destructif, un nom étranger ou une coquille ne peut pas viser un DC joint à la main ou un autre domaine. Il seize les rôles FSMO du mort, exécute `samba-tool domain demote --remove-other-dead-server=<NETBIOS> -H sam.ldb`, et vérifie que l'objet serveur a disparu avant de signaler l'éviction (un mort encore vivant re-réplique son objet → retry).
    - Pour retirer un set entier, gardez-le déclaré dans `spec.dcs` (quitte à baisser son `count`) jusqu'à l'éviction de son dernier membre ; ne supprimez l'entrée qu'ensuite.
- L'opérateur supprime ensuite Pod, PVC et Service de la cible, la retire du statut, efface les annotations et émet un Event `DCEvicted`.

:::caution[Le DC racine ne s'évince pas]
Évincer le DC racine (`…-0`, celui qui a provisionné) n'est pas supporté dans cette version. Retirez les DC d'index supérieur.
:::

## Changer le profil de sécurité

`spec.security.profile` (`Hardened` par défaut, ou `Compatible`) et `spec.security.overrides` (paramètres `smb.conf` `[global]` bruts par-dessus le profil). Voir le [Modèle de sécurité](/fr/security/) et [SambaDomain](/fr/reference/sambadomain/#profil-de-securite) pour le détail des paramètres.

- Un changement de profil ou d'override re-rend le `smb.conf` → `spec-hash` → redémarrage des DC (rolling en multi-DC). Ce n'est pas un rechargement à chaud.
- Un override qui contredit `Hardened` est appliqué, mais lève la condition `SecurityProfileWeakened` (message = les paramètres affaiblis) et un Event `Warning`.
- Un paramètre géré par l'opérateur (realm, netbios, rôle serveur, chemins TLS, `dns update command`, port drsuapi…) ne peut pas être surchargé : le domaine passe `Ready=False`/`InvalidConfiguration` jusqu'à correction.

## Disponibilité (multi-DC)

- **PodDisruptionBudget** `<domaine>-dc-pdb`, `maxUnavailable=1` — créé uniquement en multi-DC ; un drain de nœud ne descend qu'un DC à la fois. Il protège les évictions de nœud, pas les redémarrages que l'opérateur déclenche lui-même. Absent (et supprimé) en mono-DC.
- **Anti-affinité par défaut** : pour un jeu `count>1` sans `placement.affinity` propre, l'opérateur ajoute une anti-affinité souple (préférée) sur `kubernetes.io/hostname`, pour étaler les réplicas sur les nœuds. Dès que le jeu fixe sa propre `placement.affinity`, c'est elle qui prime.
- **Service du domaine** : le Service `corp` fait du round-robin sur les DC prêts ; `status.dns.nameservers` pointe les clients vers eux.
- **`DNSRegistered`** est une condition séparée de `Ready` : un souci d'enregistrement DNS est visible sans sortir du Service un DC par ailleurs fonctionnel.

## Hibernation

L'hibernation libère le compute d'un domaine ou d'un composant tout en gardant son état sur disque — comme l'hibernation de CloudNativePG. Vous mettez un déploiement en pause (nuit, week-end, environnement de démo) sans le détruire ni le reprovisionner : au réveil, il repart de ses volumes existants, sans restauration ni rejoin.

### Domaine entier

`spec.hibernation` sur le `SambaDomain` est un booléen **tout-ou-rien** : il hiberne tous les contrôleurs du domaine à la fois (pas de « certains DC en service, d'autres en pause »).

```yaml
spec:
  hibernation: true
```

Quand il passe à `true`, l'opérateur :

- supprime les **pods** de tous les DC ;
- conserve leurs **PVC**, **Services** et **certificats** TLS ;
- vide `status.domainControllers`, passe `status.health` à `Hibernated` et pose la condition `Hibernated = True` ; le domaine passe `Ready = False`/`Hibernated`.

Remettez `spec.hibernation` à `false` (ou retirez le champ) pour réveiller le domaine : chaque DC est recréé avec le même nom, le même PVC et la même identité AD, et redémarre sur sa base existante — exactement comme un redémarrage par `spec-hash`, sans reprovision ni rejoin. En multi-DC, les DC reviennent dans l'ordre ; le join séquentiel ne rejoue pas, puisque les volumes sont déjà joints. Au réveil, `status.health` passe brièvement `Critical` (aucun DC ne sert encore) puis `OK`.

L'hibernation du domaine ne cascade pas vers les composants membres (SambaFileServer, SambaRadius…) : hibernez-les séparément si besoin.

### Composant membre

Chaque composant à pods porte le même champ `spec.hibernation` : `SambaFileServer`, `SambaRadius`, `SambaCertEnrollment`, `UpdateServer`, et la passerelle d'un `SambaFederation`.

```yaml
spec:
  hibernation: true
```

- **Composants servis par un Deployment** (RADIUS, enrôlement, serveur de mises à jour, passerelle de fédération) : l'opérateur **met les réplicas à zéro**. Le Deployment, le Service et la configuration restent.
- **SambaFileServer** (pod dédié, comme un DC) : l'opérateur **supprime le pod** et **garde les PVC** des partages. Au réveil, le pod est recréé sur ses volumes.

Dans les deux cas la condition `Hibernated` reflète l'état (`True` en pause, `False`/`Running` en service) et remettre `spec.hibernation` à `false` réveille le composant.

Un site RODC (`SambaDomainRO`) porte aussi `spec.hibernation` : comme un domaine, ses pods RODC sont supprimés et leurs PVC, Services et certificats gardés (le credential de join matérialisé est retiré). Le site repart de ses volumes au réveil, sans rejoin.

## Démontage (teardown)

Chaque ressource CNDS porte le finalizer `cnds.dev/finalizer`. À la suppression d'un `SambaDomain`, l'opérateur supprime les Pods, Services, ConfigMaps, certificats et Secrets TLS des DC. Le PVC et le Secret admin ne sont supprimés que si `reclaimPolicy: Delete` ; sinon ils survivent ([`Retain`](/fr/reference/sambadomain/)).

Ordre à respecter :

1. **Supprimez les CR CNDS pendant que l'opérateur tourne encore**, pour que les finalizers s'exécutent : d'abord les objets d'annuaire et features, puis les domaines.
   ```bash
   kubectl -n <ns> delete sambafileservers,sambadomainbackups,sambatrustedcas,\
     sambagrouppolicies,sambausers,sambagroups,sambaorganizationalunits,sambadnsrecords --all
   kubectl -n <ns> delete sambadomains --all
   ```
2. `helm uninstall cnds -n cnds-system`.
3. Supprimez les namespaces.

Helm ne met à jour les CRD qu'à la première installation ; en upgrade, il ne les touche pas. Après un changement de schéma, appliquez-les explicitement : `kubectl apply --server-side -f charts/cnds/crds/`.

### Échappatoire : strip-finalizers

Désinstaller l'opérateur alors que des CR existent encore coincerait la suppression des namespaces, puisque les finalizers sont effacés par l'agent ou l'opérateur qu'on retire — d'où l'étape 1, supprimer les CR tant que l'opérateur tourne. Si une suppression reste malgré tout coincée, la sous-commande `/manager strip-finalizers` retire tous les finalizers `cnds.dev/*` de toutes les CR CNDS des namespaces surveillés, en *last-write-wins*.

C'est une échappatoire manuelle, à lancer sciemment en dernier recours : elle n'est pas câblée en hook Helm `pre-delete`.

:::danger[Le démontage détruit l'AD]
Il détruit le domaine, et les volumes si `reclaimPolicy: Delete`. **Sauvegardez avant** ([SambaDomainBackup](/fr/reference/backup/)). Le démontage est une suppression explicite des CR puis des finalizers, dans l'ordre ci-dessus.
:::

## Ce qui déclenche quoi

| Changement | Effet | Coupure ? |
| --- | --- | --- |
| `spec.image` | Recréation des pods DC, un par un | Multi-DC : non · Mono-DC : brève |
| `spec.functionalLevel` (montée) | Rolling de revendication puis montée en ligne | Rolling (par DC) |
| `spec.functionalLevel` (baisse) | Refusé (`DowngradeRejected`), no-op | — |
| `spec.dcs[].count` ↑ / nouveau jeu | Join additif, réplication puis entrée en service | Non |
| `spec.dcs[].count` ↓ / jeu retiré | Transfert FSMO puis retrait gracieux, un DC à la fois | Non |
| Annotations `evict-dc` + `evict-confirm` | Éviction d'un DC mort (seize FSMO + remove-dead-server) | Non |
| `spec.security.*` | Recréation des pods DC (rolling) | Multi-DC : non · Mono-DC : brève |
| `spec.hibernation` (domaine ou composant) | Pods supprimés / réplicas à zéro ; PVC, Services et config gardés | Oui, pause voulue (réveil au retrait du champ) |
| Suppression du `SambaDomain` | Finalizer : nettoyage ; PVC/Secret selon `reclaimPolicy` | Terminal |

## Dépannage : un DC ne démarre pas

Le domaine publie son état dans son statut — commencez par là :

```
kubectl -n ad describe sambadomain corp
```

- **`status.health` / `healthMessage`** et **`status.domainControllers[]`** (`ready`, `reachable`, `provisioned`) donnent l'état par DC.
- La condition **`Ready`** porte la raison du blocage, par exemple : `WaitingForPod`, `WaitingForCertificate` (cert-manager n'a pas émis le certificat LDAPS), `AdminSecretMissing`, `InvalidConfiguration`, ou **`DataLoss`** (le volume du dernier DC a disparu → [restaurer une sauvegarde](/fr/reference/backup/#restauration)).

Selon le symptôme :

- **Pod bloqué en `Init` / `CrashLoopBackOff`** : un init container échoue — `kubectl -n ad describe pod <dc>` (events) et `kubectl -n ad logs <dc> -c <init>`. Un enrôlement du certificat KDC en échec est aussi remonté sur la condition `KDCCertificate` du domaine.
- **Le DC refuse de démarrer après un changement d'`spec.image`** avec un message de version : c'est le [garde-fou anti-saut de version](#garde-fou-anti-saut-de-version). Montez une release à la fois, ou forcez avec `allow-version-skip`.
- **Le DC refuse de démarrer après une restauration** avec un message *functional level* : la base restaurée est à un niveau supérieur à `spec.functionalLevel` ; alignez `spec.functionalLevel` sur celui de la sauvegarde.
- **Mono-DC avec `DataLoss`** et pas de sauvegarde : le volume est perdu ; l'opérateur ne reprovisionne jamais — une restauration est nécessaire.
