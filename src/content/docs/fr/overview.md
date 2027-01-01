---
title: "CNDS"
---

**CNDS** — *Cloud Native Directory Services* — fait tourner un annuaire d'entreprise compatible Active Directory sur Kubernetes. Le domaine, ses contrôleurs, ses utilisateurs et tout l'écosystème autour (serveurs de fichiers, GPO, PKI, RADIUS, fédération) se décrivent en ressources Kubernetes. Vos postes Windows et Linux s'y joignent et s'y authentifient comme sur un AD Microsoft.

Bâti sur Samba. Durci par défaut : LDAPS, PKINIT, NTLM désactivé.

:::note[À lire avant usage]
CNDS interopère avec des produits et protocoles Microsoft. Les **marques**, la **responsabilité des licences Microsoft** et la **base protocolaire** (spécifications publiques, pas de rétro-ingénierie) sont détaillées dans la page [propriété intellectuelle et licences](/fr/legal/).
:::

## Fonctionnalités

- Domaines à un ou plusieurs contrôleurs, avec ajout de DC et montées de version — Samba, niveau fonctionnel — sans interruption ni reprovisionnement.
- Gestion déclarative de l'annuaire : utilisateurs, groupes, unités d'organisation, enregistrements DNS et politiques de mot de passe.
- Serveurs de fichiers SMB, GPO, PKI (AD CS), RADIUS 802.1X et fédération d'identité, chacun décrit par une ressource dédiée.
- Migration d'un AD Windows existant : jointure de la forêt, réplication et bascule des rôles FSMO.
- Administration en `kubectl`, en YAML ou depuis la [console web](/fr/console-web/).

## Capacités

| Domaine | Ressource(s) | Pour quoi |
| --- | --- | --- |
| **Domaine & DC** | [`SambaDomain`](/fr/reference/sambadomain/) | Le domaine, ses contrôleurs, le niveau fonctionnel, le profil de sécurité, la restauration. |
| **Migration** | [`SambaDomain.joinExisting`](/fr/migration/) | Reprendre un AD Windows : joindre la forêt comme contrôleur inscriptible, puis basculer les rôles FSMO. |
| **Périphérie (RODC)** | [`SambaDomainRO`](/fr/reference/rodc/) | Réplica en lecture seule d'un domaine distant — agence, DMZ, edge. |
| **Annuaire** | [`SambaUser` · `SambaGroup` · `SambaOrganizationalUnit` · `SambaDNSRecord` · `SambaPasswordPolicy`](/fr/reference/directory/) | Utilisateurs, groupes, OU, enregistrements DNS et politiques de mot de passe fines, en YAML. |
| **Machines (ODJ)** | [`SambaComputer`](/fr/reference/computer/) | Compte machine et blob Offline Domain Join : joindre une VM ou un poste hors-ligne (air-gap, image dorée, flotte). |
| **Fichiers** | [`SambaFileServer`](/fr/reference/fileserver/) | Partages SMB membres du domaine, droits par groupes AD. |
| **Sauvegarde / restauration** | [`SambaDomainBackup` · `SambaDomainRestore`](/fr/reference/backup/) | Sauvegarde vers PVC ou S3, et restauration orchestrée du domaine. |
| **Stratégies** | [`SambaGroupPolicy`](/fr/reference/grouppolicy/) | GPO de registre et leurs liens. |
| **PKI / AD CS** | [`SambaCertEnrollment`](/fr/reference/cert-enrollment/) · [`SambaTrustedCA`](/fr/reference/trustedca/) · [PKINIT](/fr/reference/pkinit/) | Enrôlement de certificats, publication de CA, login par certificat. |
| **Réseau 802.1X** | [`SambaRadius`](/fr/reference/radius/) | FreeRADIUS EAP-TLS et EAP-TTLS-PAP. |
| **Comptes de service** | [`SambaGMSA`](/fr/reference/gmsa/) · [`SambaServiceAccount`](/fr/reference/serviceaccount/) | gMSA à mot de passe tournant, comptes de bind en lecture seule. |
| **Mises à jour Windows** | [`UpdateMirror` · `UpdateServer` · `UpdateApproval`](/fr/windows-updates/) | Miroir des mises à jour Microsoft, serveur compatible WSUS, approbation par anneau de postes. |
| **Fédération d'identité** | [`SambaFederation`](/fr/reference/federation/) | Pont vers un fournisseur d'identité comme Keycloak. |
| **Console web** | [Plugin Headlamp](/fr/console-web/) | Administration graphique de toutes ces ressources. |
| **Observabilité** | [Métriques Prometheus](/fr/observability-metrics/) · [Journaux Windows → SIEM](/fr/observability-siem/) | Santé du domaine, des DC, des rôles FSMO et des sauvegardes ; collecte des événements des postes. |

## Par où commencer

1. [**Démarrage rapide**](/fr/getting-started/) — provisionner un premier domaine.
2. [**Installation (Helm)**](/fr/install/) — déployer l'opérateur et ses CRD.
3. [**Modes de gestion**](/fr/modes-de-gestion/) — `Managed` et `Detached`.
4. [**Modèle de sécurité**](/fr/security/) — pouvoirs de l'opérateur, profil durci, mot de passe admin.
5. [**Cycle de vie & mises à niveau**](/fr/lifecycle/) — version de Samba, niveau fonctionnel, multi-DC, teardown.

## Prérequis

- Kubernetes ≥ 1.30.
- **cert-manager**, avec un `Issuer` ou `ClusterIssuer` pour les certificats LDAPS.
- Un **LoadBalancer** (Cilium, MetalLB, kube-vip…) et son pool d'adresses — ou `dcAddressing: ClusterIP` pour un domaine interne au cluster.
- Une **StorageClass bloc `ReadWriteOnce`**. Les bases de Samba ne tournent pas sur un système de fichiers réseau.
