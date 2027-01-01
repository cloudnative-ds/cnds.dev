---
title: "Relation d'approbation (`SambaTrust`)"
---

:::note[Composant équivalent Microsoft]
Les relations d'approbation Active Directory s'appuient sur Samba et la spécification publique `MS-ADTS`. `Active Directory` et `Windows` sont des marques de Microsoft. Voir la page [propriété intellectuelle et licences](/fr/legal/).
:::

`SambaTrust` crée une **relation d'approbation (trust) Active Directory** entre un domaine local CNDS et un domaine **étranger** — une autre forêt CNDS, ou un AD Windows. Le domaine étranger se décrit comme pour un serveur de fichiers externe ou un RODC : realm, NetBIOS, DC joignables, et un Secret portant un compte autorisé à créer le trust.

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaTrust
metadata:
  name: corp-to-partners
  namespace: samba-corp
spec:
  domainRef:
    name: corp                      # SambaDomain local (même namespace)
  remote:
    realm: PARTNERS.EXAMPLE.ORG
    netbiosName: PARTNERS
    dcAddresses: [10.1.0.10]         # DC inscriptibles du domaine distant
    joinSecretRef:                   # compte Domain Admin du domaine distant, clés username/password
      name: partners-trust-admin
  type: external                     # external | forest
  direction: both                   # incoming | outgoing | both
  deletionPolicy: Delete             # Delete | Orphan
```

## Prérequis DNS : forward conditionnel (automatique)

La création d'un trust — et l'authentification qui le traverse ensuite — exige que **chaque forêt résolve les enregistrements AD de l'autre**, dont la zone de localisation `_msdcs`, **sans boucle de forward**. Le DNS **interne** de Samba n'a qu'un forwarder global, ce qui crée une boucle quand deux domaines se renvoient mutuellement leurs requêtes. Le domaine local doit donc utiliser le backend **BIND9** (`spec.dns.backend: bind9`).

L'opérateur **pose lui-même** le forward conditionnel vers le realm distant à partir de `spec.remote.dcAddresses`, puis recharge BIND9 **à chaud** (pas de redémarrage du DC). Vous n'avez rien à déclarer dans `spec.dns.conditionalForwarders` pour un trust : les adresses du domaine distant suffisent.

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaDomain
metadata:
  name: corp
  namespace: samba-corp
spec:
  # ...
  dns:
    backend: bind9        # requis ; le forward vers le realm distant est posé par l'opérateur
```

C'est ce que fait un DC Windows (conditional forwarders **sur le DC**). Voir [`SambaDomain.spec.dns`](/fr/reference/sambadomain/). Le domaine distant doit résoudre symétriquement le realm local (il pose de même son forward depuis le `dcAddresses` de son propre `SambaTrust`) pour un trust `both` ou pour l'authentification entrante. Un `spec.dns.conditionalForwarders` déclaré à la main reste honoré et a la priorité : l'opérateur ne double pas une zone déjà présente.

## Identifiants

`spec.remote.joinSecretRef` porte un compte du domaine **distant** autorisé à créer un trust (un Domain Admin de la racine de forêt distante), clés `username`/`password`. Il est passé à `samba-tool` par l'entrée standard (jamais en argument ni en variable d'environnement), sur le DC qui tient le contexte privilégié local (émulateur PDC). Supprimez le Secret une fois le trust établi.

## Champs de `spec`

| Champ | Défaut | Description |
| --- | --- | --- |
| `domainRef` | requis | `SambaDomain` local (même namespace) sur lequel le trust est créé. |
| `remote` | requis | Domaine étranger approuvé : `realm`, `netbiosName`, `dcAddresses[]`, `joinSecretRef`. |
| `type` | `external` | `external` (un seul domaine, filtrage SID par défaut) ou `forest` (trust de forêt à forêt, transitif, entre racines de forêt). |
| `direction` | `both` | Sens du point de vue du domaine local : `incoming` (le distant nous approuve), `outgoing` (nous approuvons le distant), `both`. |
| `deletionPolicy` | `Delete` | À la suppression de la ressource : `Delete` (`samba-tool domain trust delete`) ou `Orphan` (laisse le trust dans l'annuaire). |

## Statut

| Champ | Description |
| --- | --- |
| `trustedRealm` | Le realm distant approuvé (affichage). |
| `conditions` | `Ready` quand le trust est établi. |

## Vérifier

Sur un DC du domaine local :

```console
$ samba-tool domain trust list
Type[External] Transitive[No]  Direction[BOTH]     Name[partners.example.org]
```

Et, pour un `kinit` inter-realm (le local obtient un TGT du realm distant), que le forward conditionnel résout le DC distant :

```console
$ kinit administrator@PARTNERS.EXAMPLE.ORG
$ klist | grep krbtgt/PARTNERS
```
