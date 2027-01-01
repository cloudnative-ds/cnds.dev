---
title: "Mises à jour Windows (remplacement WSUS)"
---

:::note[Composant équivalent Microsoft]
CNDS couvre les fonctions de WSUS via les protocoles publiquement documentés `MS-WUSP` et `MS-WSUSSS`, sans code ni rétro-ingénierie Microsoft. `WSUS` et `Windows` sont des marques de Microsoft. Voir [propriété intellectuelle et licences](/fr/legal/).
:::

CNDS **permet de servir aux machines du domaine un catalogue hors-ligne de mises à jour Windows officielles**, **sans WSUS** — ni IIS, ni SQL Server — y compris en **airgap** ; ce sont les postes qui s'actualisent via leur agent Windows Update. Un serveur compatible **MS-WUSP** écrit en Go sert les mêmes fragments de métadonnée que Windows Update ; un miroir parle **MS-WSUSSS** pour récupérer métadonnée et contenu depuis Microsoft. Trois ressources (`cnds.dev/v1alpha1`) composent le sous-système ; leurs champs sont détaillés dans la [référence](/fr/reference/updatemirror/).

## Modèle à deux zones (airgap)

![Modèle airgap à deux zones : UpdateMirror (zone Internet) écrit la destination, répliquée à travers l'airgap, lue par UpdateServer (zone isolée) qui sert les postes en MS-WUSP ; UpdateApproval sélectionne les KB.](/assets/updates-flow.svg)

Le sous-système sépare une **zone Internet** d'une **zone isolée** :

- **`UpdateMirror`** (zone Internet, `CronJob`) met en miroir la métadonnée et le contenu depuis Microsoft et les écrit dans une **destination** unique.
- La **destination** est **répliquée à travers l'airgap** vers la zone isolée.
- **`UpdateServer`** (zone isolée, `Deployment` + Service) lit cette même destination et sert les postes en **MS-WUSP** (`:8530`).
- **`UpdateApproval`** choisit les mises à jour offertes — par KB, GUID ou classification — et à quels **anneaux** de clients (p. ex. Test → Pilote → Production). Rien n'est offert tant que ce n'est pas approuvé.

Le miroir est un `CronJob` (les mises à jour arrivent par vagues, un pull périodique suffit) ; le serveur, un `Deployment` permanent.

## Stockage et traversée de l'airgap

La destination est un backend unique servi en **HTTP Range** (requis par BITS et la WUA) : **S3/Ceph** (ObjectBucketClaim), **registre OCI**, ou **PVC local**. La traversée de l'airgap est un **geste d'ops**, pas orchestré par l'opérateur : réplication de registre (`oras cp`, Zot, Harbor), synchronisation de bucket, ou support physique.

Pour un airgap strict, le binaire **`update-mirror` tourne seul, hors cluster** (`--local-dir`) : il produit une arborescence transportable sur support physique vers la zone isolée, sans opérateur ni S3. En demi-airgap, miroir et serveur visent la même destination, sans réplication.

## Intégrité : catalogue signé

Le miroir **signe** le catalogue publié (cosign, referrer OCI 1.1) ; la zone isolée **vérifie** la signature avant de servir. À clé et airgap-native : pas de Fulcio, pas de Rekor, aucun réseau hors du registre.

## Diriger les postes

Les postes scannent le serveur via une **GPO Windows Update** (URL du serveur + anneau de ciblage), que la [console web](/fr/console-web/) pose en un clic (« Diriger les postes vers ce serveur »).

## Aller plus loin

Champs des CRD et détails : **[UpdateMirror](/fr/reference/updatemirror/)**, **[UpdateServer](/fr/reference/updateserver/)**, **[UpdateApproval](/fr/reference/updateapproval/)**, **[Stockage, OCI & signature](/fr/reference/updates-storage/)**.
