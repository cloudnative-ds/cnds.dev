---
title: "Métriques Prometheus"
---

L'opérateur expose des **métriques métier** (préfixe `cnds_`) sur l'endpoint `/metrics` de controller-runtime. Toutes sont **dérivées du status** des ressources, sans lire de Secret ni interroger un DC.

## Activer

Désactivé par défaut. Dans les `values` du chart :

```yaml
metrics:
  enabled: true              # sert /metrics en HTTP sur le port 8080 + crée le Service metrics
  serviceMonitor:
    enabled: true            # nécessite les CRD du Prometheus Operator
    labels:  # pour être sélectionné par votre Prometheus
      release: kube-prometheus-stack
  prometheusRule:
    enabled: true            # alertes d'exemple (voir plus bas)
```

Sans Prometheus Operator, laissez `serviceMonitor`/`prometheusRule` à `false` et scrapez le Service `*-metrics` (port 8080) vous-même.

## Métriques exposées

| Métrique | Type | Labels | Sens |
| --- | --- | --- | --- |
| `cnds_domain_ready` | gauge | `namespace`, `domain` | 1 si la condition `Ready` du domaine est vraie. |
| `cnds_domain_health_code` | gauge | `namespace`, `domain` | Santé : `0` OK, `1` Degraded, `2` Critical, `3` Unknown. |
| `cnds_domain_dc_total` | gauge | `namespace`, `domain` | Nombre de DC suivis pour le domaine. |
| `cnds_domain_dc_ready` | gauge | `namespace`, `domain` | Nombre de DC actuellement `Ready`. |
| `cnds_domain_functional_level_info` | gauge (=1) | `namespace`, `domain`, `level` | Niveau fonctionnel AD courant, porté en label. |
| `cnds_domain_fsmo_role` | gauge (=1) | `namespace`, `domain`, `role`, `holder` | Quel DC (`holder`) détient chaque rôle FSMO. |
| `cnds_dc_ready` | gauge | `namespace`, `domain`, `dc` | 1 si ce DC sert les clients. |
| `cnds_dc_reachable` | gauge | `namespace`, `domain`, `dc` | 1 si l'opérateur a joint l'agent du DC et que Samba tourne. |
| `cnds_backup_last_success_timestamp_seconds` | gauge | `namespace`, `domain` | Heure Unix de la dernière sauvegarde `SambaDomainBackup` réussie. |
| `cnds_domain_security_profile_info` | gauge (=1) | `namespace`, `domain`, `profile` | Profil de sécurité smb.conf : `Hardened` ou `Compatible`. |
| `cnds_domain_security_weakened` | gauge | `namespace`, `domain` | 1 si des `overrides` affaiblissent le profil Hardened (condition `SecurityProfileWeakened`). |
| `cnds_domain_management_info` | gauge (=1) | `namespace`, `domain`, `mode` | Mode de gestion : `Managed` ou `Detached`. |
| `cnds_component_ready` | gauge | `namespace`, `component`, `name` | 1 si la condition `Ready` du composant est vraie. `component` ∈ `fileserver`, `radius`, `federation`, `certenrollment`. |

Les séries par DC / par rôle sont **nettoyées** quand un DC quitte le jeu ou qu'un rôle se déplace, et **toutes** les séries d'un domaine sont supprimées à sa suppression (pas de métrique fantôme).

## Métriques par pod (scrape direct de l'agent)

Les métriques ci-dessus sont **agrégées** et dérivées du status par l'opérateur (façon kube-state-metrics).
Pour la santé **runtime d'un pod donné**, l'agent in-pod expose en plus un `/metrics` Prometheus sur son
port (`9100`), **scrapé directement sur chaque pod** — les labels `pod`/`namespace`/`node` sont ajoutés par
le scrape. Activer : `metrics.agentPodMonitor.enabled=true` (crée un `PodMonitor` sélectionnant les pods
`app.kubernetes.io/managed-by=cnds` dans les `watchNamespaces` ; nécessite le Prometheus Operator).

Le jeu de métriques est **role-aware** : un **DC** (ou RODC) expose `cnds_dc_*`, un **serveur de
fichiers** (membre) expose `cnds_fileserver_*` — les signaux DC (DNS, réplication, FSMO) n'ont aucun sens
sur un membre et ne sont donc pas émis. Les pods d'enrôlement / fédération n'exposent pas ce port et ne sont pas
scrapés par ce `PodMonitor` (voir leurs propres sections).

**Sur un DC :**

| Métrique | Type | Description |
| --- | --- | --- |
| `cnds_dc_up` | gauge (=1) | L'agent du DC répond (l'absence de la série = DC down). |
| `cnds_dc_dns_healthy` | gauge | 1 si le DNS AD de ce DC répond correctement. |
| `cnds_dc_replication_healthy` | gauge | 1 si la réplication DRS de ce DC est sans échec. |
| `cnds_dc_join_infra_ready` | gauge | 1 si l'infra de jointure est présente (détenteur PDC). |
| `cnds_dc_directory_syncs_total` | counter | Passes de réconciliation d'annuaire de l'agent in-pod. |
| `cnds_dc_fsmo_role` | gauge (=1) | Une série par rôle FSMO détenu (`role`). |

**Sur un serveur de fichiers (`SambaFileServer`) :**

| Métrique | Type | Description |
| --- | --- | --- |
| `cnds_fileserver_up` | gauge (=1) | L'agent du membre répond (l'absence de la série = pod down). |
| `cnds_fileserver_joined` | gauge | 1 si le membre est joint au domaine et sert SMB. |
| `cnds_fileserver_shares` | gauge | Nombre de partages SMB servis par ce membre. |
| `cnds_fileserver_directory_syncs_total` | counter | Passes de convergence config/partages de l'agent. |

Ces métriques réutilisent le status que l'agent publie déjà.

## Métriques de l'enrôlement (`ces-server`)

Le service d'enrôlement (CEP/CES, CRD `SambaCertEnrollment`) expose ses compteurs sur un **port plain-HTTP
dédié** (`ces-metrics`, `9100`), distinct du port TLS `8443` des requêtes CEP/CES. Prometheus le scrape sans
Kerberos ni certificat client. Le même `agentPodMonitor` le couvre (endpoint `ces-metrics`) — rien de plus à
activer. Les compteurs d'enrôlement sont incrémentés **après authentification**, donc ils reflètent de vrais
résultats d'enrôlement, pas les étapes `401 Negotiate` de la poignée de main SPNEGO.

| Métrique | Type | Description |
| --- | --- | --- |
| `cnds_ces_up` | gauge (=1) | Le ces-server répond (l'absence de la série = down). |
| `cnds_ces_cep_requests_total` | counter | Requêtes de politique CEP servies (post-auth). |
| `cnds_ces_enroll_requests_total` | counter | Requêtes d'enrôlement CES reçues (post-auth). |
| `cnds_ces_enroll_success_total` | counter | Enrôlements ayant renvoyé un certificat (HTTP 2xx). |
| `cnds_ces_enroll_failure_total` | counter | Enrôlements en échec (non-2xx). |

Un taux d'échec d'enrôlement se lit `rate(cnds_ces_enroll_failure_total[5m])`.

## Alertes d'exemple

`prometheusRule.enabled: true` installe les alertes d'exemple suivantes :

| Alerte | Expression | Pour |
| --- | --- | --- |
| `SambaDomainNotReady` | `cnds_domain_ready == 0` | 15 min |
| `SambaDomainCritical` | `cnds_domain_health_code >= 2` | 5 min |
| `SambaDomainControllerDown` | `cnds_domain_dc_ready < cnds_domain_dc_total` | 15 min |
| `SambaBackupTooOld` | `time() - cnds_backup_last_success_timestamp_seconds > 36*3600` | 1 h |
| `SambaSecurityWeakened` | `cnds_domain_security_weakened == 1` | 1 h |
| `SambaCertExpiringSoon` | `(cnds_dc_cert_expiry_timestamp_seconds or cnds_ces_cert_expiry_timestamp_seconds) - time() < 14*86400` | 1 h |

## Expiration des certificats

L'expiration est exposée **par le composant qui détient le certificat**. Chaque métrique est un **timestamp
Unix d'expiration** (valeur absolue, qui ne dérive pas entre deux scrapes) ; on calcule les jours restants côté
PromQL : `(<métrique> - time()) / 86400`.

| Métrique | Labels | Source | Sens |
| --- | --- | --- | --- |
| `cnds_dc_cert_expiry_timestamp_seconds` | `cert="kdc"` | agent du DC | Expiration du certificat KDC PKINIT (le logon par carte/PKINIT casse s'il expire). |
| `cnds_ces_cert_expiry_timestamp_seconds` | `cert="tls"` | ces-server | Expiration du certificat TLS du service d'enrôlement. |

Non encore exposés : le certificat LDAPS du DC (Samba le gère en interne) et les CA (NTAuth, CA d'enrôlement)
— suivis en attendant par la condition `Ready` des `Certificate` cert-manager et le champ `KDCCertificate`
du `SambaDomain`. L'alerte `SambaCertExpiringSoon` ci-dessus se déclenche sous 14 jours.
