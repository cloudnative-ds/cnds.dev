---
title: "Console web (plugin Headlamp)"
---

CNDS s'administre aussi depuis une **console web** : un plugin pour [Headlamp](https://headlamp.dev), l'interface
web de Kubernetes. Elle reprend les usages des consoles d'administration d'annuaire (arborescence à gauche, liste
au centre, propriétés en dialogue, clic droit) au-dessus des ressources CNDS.

La console est un **client** : elle lit et écrit les mêmes ressources (`cnds.dev/v1alpha1` et leurs ConfigMaps)
qu'un `kubectl apply` ou un dépôt GitOps. Tout ce qu'elle produit s'exprime en manifestes, et tout ce qu'on
déclare en YAML s'y affiche.

![Les domaines du cluster](/assets/ui/domaines.png)

## Installation

Le plugin s'installe comme tout plugin Headlamp : déposez son dossier `cnds` (`main.js` + `package.json`)
dans le répertoire des plugins (Headlamp de bureau), ou dans le volume de plugins du déploiement Headlamp du
cluster. L'entrée **CNDS** apparaît dans la barre latérale.

L'interface existe en **anglais** (par défaut) et en **français** : elle suit le sélecteur de langue de Headlamp
(Paramètres › Langue).

Aucun droit propre : la console agit **avec les droits Kubernetes de l'utilisateur connecté**. Elle les teste
(`SelfSubjectAccessReview`) et grise ce qui n'est pas permis, avec un bandeau qui dit quel droit manque. Une
équipe en lecture seule voit tout sans rien pouvoir modifier.

## Principe : rien n'est écrit sans validation

Chaque création, modification ou suppression est d'abord **mise en attente** (dans l'onglet du navigateur : la file
survit à un rechargement de la page, mais les mots de passe ne sont jamais stockés). Le lien « modification(s) en
attente — vérifier et appliquer » ouvre le panneau **Modifications en attente** : liste des actions, YAML complet et,
pour une modification, les différences avec l'existant. On peut alors :

- **Appliquer au cluster** (dans un ordre sûr : ConfigMaps et Secrets créés en premier et supprimés en dernier, OU
  parentes avant leurs enfants) ;
- **Exporter YAML (GitOps)** pour un dépôt GitOps, ou le **Copier**, sans rien écrire dans le cluster ;
- annuler une action, ou **Tout annuler**.

Chaque dialogue a un interrupteur **Manifeste** qui montre la ressource exacte qui sera produite.

![Panneau des modifications en attente](/assets/ui/modifications-en-attente.png)

## Les consoles

| Console | Ressources | Ce qu'on y fait |
|---|---|---|
| **Domaines** | `SambaDomain`, pods DC | santé (et historique si Prometheus collecte CNDS), contrôleurs, conditions, configuration, événements |
| **Utilisateurs et ordinateurs** | `SambaUser`, `SambaGroup`, `SambaOrganizationalUnit` | arborescence de l'annuaire, création et propriétés des comptes, appartenance aux groupes |
| **Stratégies de groupe** | `SambaGroupPolicy` + ConfigMap `policy.json` | liens, héritage, modélisation, adoption des GPO créées hors CNDS, rapport |
| **Éditeur de stratégie** | ConfigMap `policy.json` | modèles d'administration (ADMX), recherche, options de sécurité typées |
| **Stratégies de comptes** | `SambaDomain.spec.passwordPolicy`, `SambaPasswordPolicy` | mot de passe, verrouillage, stratégies affinées |
| **Services de fichiers** | `SambaFileServer` | partages, droits, accès effectif d'un utilisateur |
| **Autorité de certification** | `SambaCertEnrollment`, `SambaCertRevocation`, `SambaTrustedCA` | services d'inscription, modèles, révocation, AC publiées |
| **Comptes de service** | `SambaGMSA`, `SambaServiceAccount`, `SambaFederation` | gMSA, comptes de fédération, adaptateur IdP |
| **Serveur RADIUS** | `SambaRadius` | clients, méthodes d'authentification, secrets partagés |
| **Sites et services** | `SambaDomainRO` | contrôleurs en lecture seule (RODC) |
| **Mises à jour** | `UpdateMirror`, `UpdateServer`, `UpdateApproval` | miroirs, serveurs, approbations par anneau, signature et fraîcheur du catalogue |
| **Sauvegarde et récupération** | `SambaDomainBackup`, `SambaDomainRestore` | sauvegardes, restauration, reprise après sinistre |
| **DNS** | `SambaDNSRecord` | enregistrements du domaine |

### Domaines

La page d'un domaine regroupe sa santé, ses contrôleurs (état des pods, redémarrages et leur cause, ressources),
toutes ses conditions, sa configuration et ses événements.

![Vue d'ensemble d'un domaine](/assets/ui/domaine-vue-ensemble.png)

![Contrôleurs de domaine et leurs pods](/assets/ui/domaine-controleurs.png)

### Utilisateurs et ordinateurs

Seuls les objets sous l'OU racine gérée (`spec.directory.rootOU`, `cnds` par défaut) sont modifiables ; les
conteneurs intégrés s'affichent, grisés.

![Annuaire](/assets/ui/annuaire.png)

![Création d'un utilisateur](/assets/ui/annuaire-nouvel-utilisateur.png)

### Stratégies de groupe

![Héritage des stratégies sur une OU](/assets/ui/gpo-heritage.png)

![Nouvelle GPO liée à une OU](/assets/ui/gpo-nouvelle.png)

![Modélisation : stratégie résultante d'un conteneur](/assets/ui/gpo-modelisation.png)

L'éditeur de stratégie lit les modèles d'administration du **magasin central** : des ConfigMaps étiquetées
`cnds.dev/policy-definitions=true` dans le namespace du domaine (ajouter des modèles, c'est ajouter une
ConfigMap), plus un jeu de modèles intégré au plugin. Voir [SambaGroupPolicy](/fr/reference/grouppolicy/).

#### Charger les modèles d'administration (magasin central)

Sans magasin central, l'éditeur ne propose que les modèles intégrés au plugin (Windows Update, durcissement
CNDS, quelques réglages système). Pour disposer de tous les réglages Windows, ou de ceux d'un éditeur
(navigateurs…), chargez leurs fichiers `.admx` / `.adml` dans le namespace du domaine.

Le script `hack/admx-to-configmaps.sh` du dépôt du plugin convertit un dossier de modèles en ConfigMaps : fichiers
convertis en UTF-8 (Microsoft en livre en UTF-16), compressés, répartis en ConfigMaps d'au plus ~700 Kio et
étiquetées `cnds.dev/policy-definitions=true`. Il écrit le YAML sur la sortie standard : appliquez-le, ou
commitez-le dans votre dépôt GitOps.

```sh
# Usage : hack/admx-to-configmaps.sh <dossier> <namespace> [langues=fr-FR,en-US] [préfixe=admx]

# Modèles Windows : extraire le paquet « Administrative Templates (.admx) » de Microsoft (.msi)
7z x -oextracted "Administrative Templates (.admx) for Windows 11 ….msi"
hack/admx-to-configmaps.sh extracted cnds-corp fr-FR,en-US | kubectl apply --server-side -f -

# Modèles d'un éditeur (ici Firefox), avec un préfixe distinct pour ne pas écraser les précédents
hack/admx-to-configmaps.sh ./firefox/windows cnds-corp fr-FR,en-US firefox | kubectl apply --server-side -f -
```

Ajoutez `--server-side` : les ConfigMaps dépassent la taille de l'annotation qu'écrit un `kubectl apply` classique.
Les modèles chargés remplacent les modèles intégrés équivalents (catégories fusionnées, doublons masqués) ; seul
le dossier « Durcissement CNDS » reste.

Le dialogue **Magasin central (définitions ADMX)** de l'éditeur de stratégie montre chaque source (fichiers, nombre de stratégies,
erreurs d'analyse). Il permet aussi d'importer des fichiers depuis le poste ou de retirer une source, en passant
par les modifications en attente. Le jeu Windows 11 complet compte environ 3 600 stratégies.

### Stratégies de comptes, fichiers, PKI, RADIUS

![Stratégies de comptes](/assets/ui/strategies-de-comptes.png)

![Accès effectif d'un utilisateur à un partage](/assets/ui/fichiers-acces-effectif.png)

![Autorité de certification](/assets/ui/pki.png)

![Méthodes d'authentification d'un serveur RADIUS](/assets/ui/radius.png)

### Mises à jour Windows

Miroir (zone Internet) et serveur (zone isolée) sont reliés à l'écran par leur canal ou leur destination ; la
fiche d'un serveur montre la signature du catalogue, sa fraîcheur par rapport au miroir et les postes qui y
sont dirigés. Voir [Mises à jour Windows](/fr/reference/updateserver/).

![Miroir de mises à jour](/assets/ui/maj-miroir.png)

![Serveur de mises à jour](/assets/ui/maj-serveur.png)

### Sauvegarde, DNS

![Sauvegarde et récupération](/assets/ui/sauvegarde.png)

![Enregistrements DNS](/assets/ui/dns.png)

## Ponts : la console propose, l'humain valide

L'opérateur ne pose jamais de GPO de lui-même. La console, elle, **propose** les gestes courants qui en
demandent une : un bouton ouvre un **formulaire de GPO pré-rempli**, rien n'est créé avant validation, et le
résultat est une `SambaGroupPolicy` ordinaire (éditable, versionnable), toutes valeurs sous une ruche `Policies`
— supprimer la GPO les retire des postes, sans tatouage.

| Où | Bouton | GPO pré-remplie |
|---|---|---|
| Fiche d'un `UpdateServer` | Diriger les postes vers ce serveur | `WUServer`/`WUStatusServer` = `status.endpoint`, `UseWUServer`, anneau (`TargetGroup`) optionnel |
| Approbation ciblant un anneau | Diriger les postes de l'anneau « X » | la même, avec l'anneau |
| Page d'un domaine | Synchroniser l'heure des postes sur les DC | client NTP Windows vers les adresses des DC |
| Page d'un domaine | Diriger le DNS des postes vers les DC | serveurs DNS du domaine, suffixe = royaume (prime sur le DNS DHCP) |
| `SambaCertEnrollment` avec `autoenroll: false` | Activer l'inscription automatique pour un conteneur | mêmes valeurs que la GPO gérée, liée à une OU choisie |

![Pont : GPO Windows Update pré-remplie](/assets/ui/pont-gpo-mises-a-jour.png)

![Pont : heure des postes sur les DC](/assets/ui/pont-gpo-heure.png)

Chaque GPO créée ainsi porte l'annotation `cnds.dev/bridge-of: <Kind>/<nom>` (et `cnds.dev/bridge-role` quand
une ressource a plusieurs ponts, p.ex. `time` / `dns` pour un domaine). La console s'en sert pour lister les
ponts existants (« déjà créé »), et pour **signaler** sans la corriger une GPO qui ne correspond plus (adresse
du serveur ou des DC changée).

## Limites

- La console ne lit que les ressources Kubernetes : les objets créés directement dans l'annuaire (postes
  joints, comptes faits à la main) n'y apparaissent pas, hors GPO (listées via le statut du domaine).
- L'historique de santé et les métriques demandent que Prometheus collecte CNDS (chart : `metrics.enabled` et
  `metrics.serviceMonitor.enabled`).
- La vérification de l'application des GPO reste à faire sur un poste (`gpupdate /force`, `gpresult /r`).
