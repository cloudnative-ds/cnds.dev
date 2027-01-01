---
title: "Contrôleur en lecture seule (`SambaDomainRO`, RODC)"
---

`SambaDomainRO` déploie un **RODC** (Read-Only Domain Controller) : un réplica **en lecture seule** d'un domaine inscriptible **distant** — typiquement sur un **cluster de périphérie / agence / DMZ**, contre un domaine central (un `SambaDomain` CNDS dans un autre cluster, **ou un AD Windows**).

Un RODC détient une copie **filtrée et en lecture seule** de l'annuaire : il ne porte **aucun rôle FSMO**, **refuse les écritures** (les clients sont redirigés vers un DC inscriptible) et **ne met en cache aucun secret de compte par défaut**.

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaDomainRO
metadata:
  name: edge-lyon
spec:
  source:                          # le domaine inscriptible distant à répliquer
    realm: CORP.EXAMPLE.ORG
    netbiosName: CORP
    dcAddresses: [10.0.0.10]       # DC inscriptibles joignables depuis ce cluster
    joinSecretRef:  # requis pour une source EXTERNE ; omis pour une source Managed co-localisée (voir plus bas)
      name: rodc-join
  functionalLevel: "2016"          # FL de la source ; requis si source externe à un FL > 2008_R2 (voir plus bas)
  count: 1                         # 1..7 RODC sur ce site
  image: icr.example/samba-dc:mssntp-rodc   # DOIT porter le patch RODC join.py
  tls:  # issuer cert-manager du certif LDAPS
    issuerRef:
      name: edge-issuer
  addressing: LoadBalancer         # LoadBalancer (défaut) | ClusterIP
```

Il n'y a pas de `domainRef` local : le domaine inscriptible vit ailleurs et est atteint par le réseau. La source se décrit donc comme un domaine étranger (realm, NetBIOS, adresses des DC, Secret de join), sous la même forme que [`SambaFileServer.externalDomain`](/fr/reference/fileserver/), que la source soit CNDS ou Windows.

## Identifiants de join

Joindre un RODC exige un compte à droits proches de Domain Admins **au moment du join**. CNDS fournit ce compte différemment selon la source, afin qu'aucun secret de domaine ne reste au repos :

- **Source CNDS Managed, co-localisée** (un `SambaDomain` du **même namespace** sert le `source.realm`) : omettez `joinSecretRef`. L'opérateur matérialise le credential `Administrator` du domaine source dans un Secret `<nom>-rodc-join` **le temps du join seulement**, puis le supprime une fois le RODC joint (il est recréé automatiquement si le PVC est perdu). L'agent du PDC source écrit ce Secret ; l'opérateur ne fait que le supprimer.
- **Source externe** (AD Windows, ou CNDS dans un autre cluster) : `joinSecretRef` est **requis** et porte un compte autorisé à ajouter un RODC (clés `username`/`password`). Supprimez le Secret après le join.

## Champs de `spec`

| Champ | Défaut | Description |
| --- | --- | --- |
| `source` | requis | Le domaine inscriptible distant : `realm`, `netbiosName`, `dcAddresses[]` (≥1), et `joinSecretRef` (clés `username`/`password`, droit d'**ajouter un RODC**) — **requis pour une source externe, optionnel pour une source Managed co-localisée** (voir *Identifiants de join*). |
| `functionalLevel` | — | Niveau fonctionnel AD de la **source** (`2008_R2`, `2012`, `2012_R2`, `2016`). Samba refuse de démarrer un DC dont le `ad dc functional level` est **sous** celui du domaine (sinon `failed to prime database`). Pour une source **Managed co-localisée**, l'opérateur l'hérite du `SambaDomain` vivant et ce champ est ignoré. Pour une source **externe** (le domaine distant est opaque), **déclarez-le** s'il est au-dessus de `2008_R2`. |
| `count` | `1` | Nombre de RODC sur ce site (1–7). Pods nommés `<name>-<n>`. |
| `image` | image opérateur | Image du conteneur DC. **DOIT** porter le **patch RODC `join.py` Kerberos** (`samba-dc:mssntp-rodc` ou plus récent) : la réplication filtrée se lie en Kerberos pendant que `ntlm auth = disabled`. |
| `tls.issuerRef` | requis | Issuer cert-manager du certificat **LDAPS** servi aux clients de périphérie. |
| `addressing` | `LoadBalancer` | Exposition de chaque RODC (et l'adresse qu'il enregistre pour lui dans la zone AD) : `LoadBalancer` (joignable par les clients edge) ou `ClusterIP`. |
| `storage` | — | Volume de base du RODC (bloc, RWO). |
| `placement` / `scheduling` / `resources` | — | Placement (anti-affinité douce si `count > 1`), affinité/tolerations, ressources compute. |
| `hibernation` | `false` | **Tout-ou-rien** pour le site : `true` supprime les pods RODC en gardant leurs PVC, Services et certificats (et retire le credential de join matérialisé) ; le site passe `Ready=False`/`Hibernated`. Retirer le champ réveille les RODC depuis leurs volumes, sans rejoin. Voir [Hibernation](/fr/lifecycle/#hibernation). |

## Mise en cache des secrets (Password Replication Policy)

Par défaut, le RODC **ne cache aucun secret de compte** : le défaut de Samba **refuse tout** tant qu'un compte n'est pas ajouté au groupe **Allowed RODC Password Replication Group**. Ajoutez-y les comptes dont vous voulez autoriser l'**authentification locale** sur le site de périphérie (hors-ligne ou sans aller-retour vers le central) ; les autres sont toujours authentifiés en renvoyant au DC inscriptible.

## Statut

| Champ | Description |
| --- | --- |
| `sourceRealm` | Le realm répliqué (affichage). |
| `rodcs[]` | Par réplica : `name`, `netbiosName` (`UPPER(name)-<n>`), `address` (IP LB ou ClusterIP enregistrée dans la zone AD). |
| `conditions` | `Ready` quand les RODC répliquent et servent. |

Voir aussi : pour reprendre une forêt existante en promouvant des DC inscriptibles, [Migration](/fr/migration/) ; pour un serveur de fichiers membre d'un AD externe, [`SambaFileServer`](/fr/reference/fileserver/).
