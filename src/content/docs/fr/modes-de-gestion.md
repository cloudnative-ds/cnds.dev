---
title: "Modes de gestion"
---

Un `SambaDomain` se gère dans l'un de ses deux modes, portés par `spec.management`. Le mode répond à une seule question : l'opérateur écrit-il, ou non, dans l'annuaire du domaine.

## Detached

`Detached` (le défaut) limite l'opérateur au **cycle de vie du contrôleur** : pod, PVC, Service, certificat LDAPS, sauvegarde, NTP signé. Aucune ressource d'annuaire n'est appliquée, et rien n'écrit dans l'AD au nom de Kubernetes.

C'est le mode pour reprendre un domaine de production : l'automatisation opère les contrôleurs sans aucun pouvoir d'écriture sur l'annuaire.

## Managed

`Managed` ajoute les **ressources d'annuaire** : utilisateurs, groupes, unités d'organisation, enregistrements DNS, GPO, keytabs de service, publication de CA, gMSA, comptes de service. Un domaine `Managed` se décrit alors intégralement en YAML.

Ces écritures passent par l'agent du pod contrôleur ; l'opérateur lui-même ne reçoit jamais de droit d'écriture sur l'annuaire (voir [Modèle de sécurité](/fr/security/)).

Seule la transition `Managed` → `Detached` est autorisée.

## Domaines externes

Un membre du domaine n'exige pas que CNDS gère ce domaine. Un [`SambaFileServer`](/fr/reference/fileserver/) peut viser un **domaine externe** (`externalDomain`) — un AD administré entièrement ailleurs, Windows ou Samba — auquel il se joint avec des identifiants de jonction, sans que l'opérateur n'y touche.

La règle générale :

- Ce qui **écrit dans l'annuaire** exige `Managed`.
- Ce qui relève du **cycle de vie du contrôleur** ou d'un **membre** (serveur de fichiers, RADIUS) fonctionne en `Managed` comme en `Detached`.
- Seul le serveur de fichiers peut cibler un domaine externe.

## Matrice des capacités

Légende : ✅ supporté · ❌ non supporté · ⚠️ partiel · N/A sans objet.

| Capacité | Managed | Detached | Domaine externe | Rôle de l'opérateur |
|---|:--:|:--:|:--:|---|
| **[SambaDomain](/fr/reference/sambadomain/)** (le DC) | ✅ DC + agent annuaire | ✅ DC seul | — | Déploie et supervise le(s) pod(s) contrôleur ; en Managed, active en plus les reconcilers d'annuaire. |
| **[SambaUser / SambaGroup / OU](/fr/reference/directory/)** | ✅ | ❌ | ❌ | Écriture annuaire par l'agent in-DC (`directoryctl`). |
| **[SambaComputer](/fr/reference/computer/)** (ODJ) | ✅ | ❌ | ❌ | Compte machine et blob Offline Domain Join créés par l'agent in-DC. |
| **[SambaGroupPolicy](/fr/reference/grouppolicy/)** (GPO) | ✅ | ❌ | ❌ | Écrit la GPO dans SYSVOL et l'annuaire via l'agent. |
| **[SambaDNSRecord](/fr/reference/directory/)** | ✅ | ❌ | ❌ | Enregistrement DNS AD via l'agent. |
| **[SambaTrustedCA](/fr/reference/trustedca/)** | ✅ | ❌ | ❌ | Publie une CA dans NTAuth/root via l'agent. |
| **[SambaGMSA](/fr/reference/gmsa/)** | ✅ | ❌ | ❌ | Compte de service géré appliqué par l'agent. |
| **[SambaServiceAccount](/fr/reference/serviceaccount/)** | ✅ | ❌ | ❌ | Compte et keytab créés par l'agent. |
| **[SambaFederation](/fr/reference/federation/)** (bridge IdP) | ✅ | ❌ | ❌ | S'appuie sur un `SambaServiceAccount`, donc sur l'agent annuaire. |
| **[AD CS — SambaCertEnrollment](/fr/reference/cert-enrollment/)** | ✅ | ❌ | ❌ | Keytab `HTTP/<host>`, publication de CA et GPO d'autoenroll, le tout via l'agent annuaire. Pas de `externalDomain`. |
| **[PKINIT](/fr/reference/pkinit/)** (logon par certificat) | ✅ | ⚠️ | ❌ | La configuration KDC se pose sur tout contrôleur opéré ; mais les certificats de logon viennent de l'AD CS (Managed) et le mapping certificat → compte est une écriture annuaire (Managed). |
| **[NTP signé](/fr/reference/sambadomain/)** | ✅ | ✅ | N/A | Sidecar `chrony` dans le pod contrôleur (MS-SNTP signé via `ntp_signd`), indépendant des reconcilers. En externe, l'AD externe sert l'heure. |
| **[SambaDomainBackup](/fr/reference/backup/)** | ✅ | ✅ | ❌ | `samba-tool domain backup online` (Kerberos) contre le contrôleur opéré, dans les deux modes. Requiert un `domainRef` opéré. |
| **[SambaFileServer](/fr/reference/fileserver/)** (SMB) | ✅ | ✅ | ✅ | **Membre** : rejoint le domaine, applique les NT ACL localement, résout les groupes via winbind. Les groupes AD référencés doivent exister — créés par l'agent en Managed, par l'administrateur en Detached ou externe. |
| **[SambaRadius — EAP-TLS](/fr/reference/radius/)** | ✅ | ✅ | N/A | Aucune jonction requise (certificats) ; fonctionne même sans domaine. |
| **[SambaRadius — TTLS-PAP / PEAP](/fr/reference/radius/)** | ✅ | ✅ | ❌ | Jonction **membre** (keytab machine) à un `SambaDomain` opéré, Managed ou Detached ; pas de `externalDomain`. |

## Choisir un mode

- **Reprendre un AD de production** — `Detached`. Restent disponibles le serveur de fichiers (y compris vers un AD Windows externe), le RADIUS, la sauvegarde et le NTP signé. Indisponibles : les objets d'annuaire et l'AD CS, qui exigent une écriture dans l'annuaire.
- **Décrire un domaine en GitOps** — `Managed`. Tout est disponible, l'annuaire se déclare de bout en bout.
