---
title: "Rôles FSMO"
---

Active Directory réplique en **multi-maître** : n'importe quel DC accepte les écritures. Mais quelques opérations ne supportent pas d'être faites à deux endroits à la fois — elles doivent avoir un **maître unique** pour éviter les conflits. Ce sont les rôles **FSMO** (*Flexible Single Master Operations*). Samba en expose **sept** : les cinq classiques d'Active Directory, plus deux pour les partitions DNS intégrées à l'annuaire. À un instant donné, chaque rôle est détenu par **un seul DC**.

:::note[Forêt et domaine chez Samba / CNDS]
En Active Directory complet, une forêt peut contenir plusieurs domaines (arbres, domaines enfants). **Samba, en DC AD, ne gère qu'un seul domaine par forêt** : pas de domaine enfant ni d'arbre de domaines. La forêt n'est donc qu'une enveloppe autour d'un domaine unique, et le **Domain Naming Master** est de fait inactif (aucun domaine à ajouter). CNDS suit ce modèle : **un `SambaDomain` = un domaine = une forêt**. Pour relier plusieurs domaines, on déploie des forêts indépendantes et on les relie par des [relations d'approbation](/fr/reference/trust/) (`SambaTrust`, *external* ou *forest*), exactement comme vers un AD Windows.
:::

## Les sept rôles

| Rôle | Portée | Ce qu'il fait | Ce que sa perte provoque pendant l'indisponibilité |
|---|---|---|---|
| **Schema Master** | forêt | seul DC autorisé à modifier le schéma de l'annuaire | aucune modification de schéma possible (extension, installation d'une appli qui étend le schéma). **Zéro impact** sur l'exploitation courante |
| **Domain Naming Master** | forêt | ajout/suppression de domaines et de partitions d'application | impossible d'ajouter ou de retirer un domaine ou une partition. **Zéro impact** courant |
| **RID Master** | domaine | distribue aux DC des blocs de **RID** (identifiants relatifs) nécessaires pour créer des objets | chaque DC puise dans le bloc qu'il a déjà : tant qu'il lui en reste, les créations restent normales. Seule une indispo **longue** combinée à l'épuisement du bloc d'un DC l'empêche de créer de nouveaux utilisateurs/groupes/machines |
| **PDC Emulator** | domaine | source de temps faisant autorité (racine de la hiérarchie NTP du domaine), destination préférée des changements de mot de passe, traitement du verrouillage de compte, cible par défaut de l'édition des GPO | **le rôle le plus sensible.** Dérive de l'heure dans le domaine (→ *skew* Kerberos), verrouillages de compte et mots de passe tout juste changés moins bien pris en compte (un login juste après un changement de mot de passe peut échouer), édition de GPO à rediriger à la main |
| **Infrastructure Master** | domaine | tient à jour les références **inter-domaines** (correspondance SID ↔ nom) | les appartenances de groupes inter-domaines s'affichent en SID au lieu des noms. **Sans objet** dans une forêt mono-domaine, ou si tous les DC sont catalogues globaux |
| **DomainDnsZones** | partition DNS (domaine) | maître d'infrastructure de la partition DNS du domaine | le nettoyage des références croisées de cette partition est en pause. **La résolution DNS continue normalement** |
| **ForestDnsZones** | partition DNS (forêt) | idem pour la partition DNS de la forêt | idem — la résolution DNS continue normalement |

## Pourquoi les répartir

Un DC fraîchement promu détient les **sept rôles**. S'il tombe, vous les perdez tous les sept d'un coup. Les répartir sur plusieurs DC **réduit le rayon de souffle** : la perte d'un DC n'emporte que les rôles qu'il portait, les autres continuent d'être servis par leurs détenteurs.

## Comment CNDS répartit les rôles

CNDS répartit les rôles **automatiquement**, sans intervention : au **scale-up** (`spec.dcs[].count` augmente) ils sont transférés à chaud vers les nouveaux DC ; au **scale-down** ils sont consolidés sur les survivants **avant** le retrait du DC ciblé.

L'algorithme est un **tourniquet déterministe** : les sept rôles, dans un ordre fixe (`schema, naming, pdc, rid, infrastructure, domaindns, forestdns`), sont distribués un par un sur les DC **inscriptibles**, suivant leur **ordre global** — l'ordre de déclaration des sets dans `spec.dcs`, multiplié par leur `count` (les RODC sont exclus, ils ne portent aucun rôle). Aucun rôle n'est « davantage séparé » qu'un autre : c'est un tourniquet **plat**. Comme il est déterministe, chaque agent calcule le même plan et un seul DC vise chaque rôle, sans élection de leader.

Avec **deux DC**, la répartition tombe ainsi :

| DC | Rôles |
|---|---|
| dc-0 | schema, pdc, infrastructure, forestdns |
| dc-1 | naming, rid, domaindns |

### La répartition suit l'ordre, pas les zones

Prenons votre cas : un DC en zone `a`, deux en zone `b`.

```yaml
dcs:
  - name: a
    count: 1
    placement:
      nodeSelector: { topology.kubernetes.io/zone: a }
  - name: b
    count: 2
    placement:
      nodeSelector: { topology.kubernetes.io/zone: b }
```

L'ordre global est `a-0`, `b-0`, `b-1` (ordre de déclaration, puis index dans le set). Le tourniquet donne :

| DC | Zone | Rôles |
|---|---|---|
| a-0 | a | schema, rid, forestdns |
| b-0 | b | naming, infrastructure |
| b-1 | b | pdc, domaindns |

Point important : **la répartition suit l'ordre de déclaration et les `count`, pas les zones.** Les zones ne décident que du *scheduling* des pods (via `placement`) ; CNDS ne cherche pas à concentrer ni à équilibrer les rôles par zone, et ne place pas de lui-même tel rôle dans telle zone. Pour contrôler **où** vivent certains rôles, épinglez-les.

## Choisir le placement vous-même

Un set en `count: 1` peut **épingler** des rôles avec `roles:` : ils iront sur le DC de ce set, les autres complètent au tourniquet sur le reste. Un set `readOnly` (RODC) ne peut pas épingler.

```yaml
dcs:
  - name: a
    count: 1
    placement:
      nodeSelector: { topology.kubernetes.io/zone: a }
    roles: [pdc, rid]          # pdc et rid forcés sur a-0
  - name: b
    count: 2
    placement:
      nodeSelector: { topology.kubernetes.io/zone: b }
```

L'opérateur **converge** ensuite le placement vers ce que vous avez déclaré, par **transferts gracieux** (domaines *Managed*).

:::tip[Reco si vous voulez répartir à la main]
Les cinq rôles « froids » (schema, naming, infrastructure, domaindns, forestdns) ne concernent que des opérations rares — laissez-les en automatique. Ne placez délibérément que les **deux rôles sensibles au temps court** :

- **`pdc`** sur votre DC le plus **stable et le mieux connecté** (zone primaire) : c'est l'heure du domaine et le verrouillage de compte ;
- **`rid`** là où vous **créez le plus d'objets** (utilisateurs, machines).

Épingler ces deux-là et laisser le reste au tourniquet suffit dans l'immense majorité des cas.
:::

## Ce qui se passe réellement pendant une panne

Le point clé : **la plupart des rôles FSMO tolèrent une indisponibilité de quelques minutes à quelques heures sans effet visible.** Seuls deux sont sensibles au temps court :

- le **PDC Emulator** — l'heure et le verrouillage de compte ; sa perte prolongée est la plus gênante (le [Service NTP du domaine](/fr/high-availability/) répartit justement l'heure sur tous les DC pour ne pas dépendre d'un seul) ;
- le **RID Master** — et seulement si un DC épuise son bloc de RID pendant l'indispo.

Les cinq autres rôles ne concernent que des opérations **rares** (schéma, topologie de forêt, références croisées) que l'on ne fait pas en continu. C'est pourquoi la perte **transitoire** d'un DC, même détenteur de rôles, ne casse quasiment jamais l'exploitation : il suffit de transférer les rôles quand le DC revient, ou de les **saisir** sur un survivant si le DC est définitivement perdu — ce que CNDS fait pour vous au scale-down. La répartition des rôles est une brique de la [haute disponibilité](/fr/high-availability/).

## Vérification formelle du transfert

Le moment délicat du multi-DC, c'est quand un détenteur de rôle devient injoignable. **Saisir** (*seize*) le rôle sur un survivant est tentant — mais si l'ancien détenteur est en réalité **vivant** (simple partition réseau), on obtient **deux** détenteurs du même rôle : un *split-brain*. La règle de CNDS est donc de **ne jamais saisir automatiquement** un rôle dont le détenteur pourrait être vivant :

- **transfert gracieux** quand les deux DC sont joignables (le rôle se déplace atomiquement) ;
- **saisie uniquement d'un détenteur MORT**, jamais d'un détenteur simplement partitionné.

Cette règle est vérifiée par un **model-checker borné** (un mini-TLC écrit en Go, `internal/fsmomodel`) : il énumère **tous** les états atteignables — 3 DC, 2 rôles, chaque DC `vivant | partitionné | mort` — et prouve l'invariant de sûreté « **au plus un détenteur vivant par rôle** ». Résultat : **243 états atteignables, zéro split-brain**. Un **contrôle négatif** — une variante qui saisit aussi un détenteur partitionné — atteint bien un état de split-brain, ce qui prouve que la règle est *porteuse* et que le vérificateur sait détecter une violation.

![Contre-exemple du model-checker : avec « saisir seulement un détenteur mort » il reste un seul détenteur ; la variante qui saisit un partitionné crée deux détenteurs vivants, un split-brain.](/assets/fsmo-formal.svg)

Peut-on **représenter visuellement** une telle preuve ? Le graphe complet des 243 états ne se lit pas à l'œil. Ce qui est lisible — et ce que montre le schéma — c'est le **contre-exemple minimal** : deux pas suffisent à révéler le split-brain de la mauvaise règle. C'est la forme utile d'une preuve bornée : l'invariant, la règle qui compte, et la plus courte trace qui la viole.

Au-delà de ce modèle Go borné (rapide, rejoué en CI), la même propriété est prouvée **sans borne** — pour *tout* nombre de DC — en **TLA+/TLAPS** : le théorème `Spec => []NoSplitBrain`, via un invariant inductif, dont toutes les obligations sont déchargées par un prouveur SMT. Tout est auditable : la [spécification TLA+ et la preuve TLAPS](https://github.com/cloudnative-ds/cnds/tree/main/formal/fsmo) (avec `check.sh` pour rejouer le model-checking TLC et `prove.sh` pour la preuve) et le [model-checker Go](https://github.com/cloudnative-ds/cnds/blob/main/internal/fsmomodel/fsmo_model_test.go).
