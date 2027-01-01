---
title: "0002 — Multi-DC : réplicas complets et bascule FSMO maîtrisée"
---

**Contexte.** Un domaine à un seul contrôleur n'a pas de haute disponibilité : la perte du DC coupe l'authentification. Le multi-DC ajoute plusieurs contrôleurs qui répliquent l'annuaire. Active Directory est multi-maître pour l'essentiel, mais cinq opérations — sept chez Samba, avec les deux rôles DNS — exigent un **détenteur unique** : les rôles FSMO. La vraie difficulté du multi-DC n'est pas le basculement d'un réplica, c'est la gestion **sûre** de ces rôles à maître unique quand un contrôleur disparaît.

**Décision.** Un domaine CNDS est **N réplicas complets** — chacun sert l'authentification, LDAP, Kerberos et le DNS, et réplique l'annuaire. La haute disponibilité vient de ces réplicas et d'une **bascule FSMO maîtrisée**, jamais d'une duplication des rôles (impossible : ils sont à maître unique). La topologie est **déclarative** ; le placement des rôles et la réplication sont gérés par l'opérateur.

## Topologie déclarative

Les contrôleurs se déclarent en **ensembles nommés** (`spec.dcs[]`), chacun portant son nombre d'instances, son placement (zones, affinités…), ses ressources et son stockage. Un ensemble à une instance peut **épingler** des rôles FSMO ; les rôles non épinglés sont répartis **automatiquement et de façon déterministe** sur les contrôleurs inscriptibles. Le nom d'un contrôleur est stable ; le rôle qu'il détient à un instant donné est une propriété **mutable**, exposée dans l'état, jamais encodée dans le nom.

## Cycle de vie

Les contrôleurs sont ajoutés **un à la fois** : un nouveau contrôleur ne devient prêt — et le suivant ne démarre — qu'une fois sa **réplication saine dans les deux sens** et son enregistrement DNS confirmés. Tant que le domaine n'a pas convergé, un contrôleur en rattrapage est **exclu du service** pour ne pas répondre aux clients avec des données périmées. Un contrôleur retiré voit ses rôles FSMO **déplacés avant** sa démotion.

## Bascule FSMO : pas de saisie automatique

Un rôle FSMO ne bascule **jamais tout seul**. Un automate ne peut pas distinguer de façon fiable un contrôleur **mort** d'un contrôleur **partitionné** (coupure réseau) : s'il saisit le rôle d'un détenteur en réalité vivant, deux contrôleurs se croient détenteurs — *split-brain* (deux RID masters distribuant des pools de RID qui se chevauchent → SID dupliqués, corruption). CNDS applique donc :

- **transfert gracieux** quand l'ancien et le nouveau détenteur sont joignables (le rôle se déplace atomiquement) ;
- **saisie réservée à un détenteur mort**, déclenchée par une **action humaine explicite et gardée** (l'humain affirme que le contrôleur est définitivement perdu) ; l'opérateur ne saisit alors que les rôles réellement tenus par le mort et purge proprement ses traces, côté annuaire **et** côté Kubernetes.

Cette règle est **vérifiée formellement** (model-checker borné + preuve TLAPS non bornée de « au plus un détenteur vivant par rôle ») — voir la page [Rôles FSMO](/fr/fsmo/).

**Exception bornée** : les deux rôles DNS d'un domaine restauré ne peuvent être *transférés* (refus structurel `insufficient access`, bien que la partition soit inscriptible). La saisie y est la voie normale et l'opérateur l'applique — mais **uniquement** sur cette erreur précise et déterministe, jamais sur une erreur de transfert quelconque (une coupure réseau produit une autre erreur → nouvelle tentative, pas de saisie).

## Réplication SYSVOL

Samba réplique le côté LDAP des GPO mais **pas** leur côté fichier (SYSVOL) : il n'a pas de DFS-R. CNDS fournit cette réplication avec un modèle à **autorité unique = PDC emulator** : diffusion **unidirectionnelle** vers les autres contrôleurs — donc aucun conflit à fusionner — et l'autorité suit le rôle PDC s'il se déplace. Le transfert est fichier-entier, adressé par empreinte, et les **ACL NT sont copiées verbatim**. Le canal entre contrôleurs est **mTLS** (certificats du domaine). Le mécanisme est **indépendant du mode de gestion** : il couvre les GPO déclaratives, le mode détaché et le contenu édité hors-bande.

## Conséquences

- La haute disponibilité d'un domaine tient à plusieurs contrôleurs **plus** un stockage réseau et une remédiation de nœud — voir [Haute disponibilité](/fr/high-availability/).
- La perte d'un contrôleur non unique est non destructive : ses rôles se transfèrent ou se saisissent, le domaine continue. La perte du **dernier** contrôleur est une perte de données : une sauvegarde est alors nécessaire.
- La saisie n'est pas automatique : rebasculer un rôle après une panne définitive demande une action humaine. C'est un choix de sûreté, pas une limite.

## Non-objectifs

- **Saisie FSMO automatique** : refusée (split-brain).
- **SYSVOL multi-maître** (type DFS-R) : inutile — l'autorité unique évite les conflits par construction.
