---
title: "Empreinte comparée à un DC Windows"
---

Cette page compare l'empreinte d'un contrôleur de domaine servi par CNDS (pod Kubernetes) à celle d'un contrôleur Windows Server 2022 (machine virtuelle), contrôleur contre contrôleur. Les chiffres incluent l'axe où Windows est devant.

## Conditions

- **Contrôleur CNDS** : un pod avec les `podDefaults` livrés — `requests` égales aux `limits`, QoS **Guaranteed**, 1 Gio de mémoire et 500m de CPU — sur une StorageClass bloc.
- **Contrôleur Windows** : une VM Windows Server 2022 Standard, 4 vCPU et 8 Gio, contrôleur d'un domaine autonome.
- Les deux au repos, sans client, un seul contrôleur.

## Résultats

| Métrique | Contrôleur CNDS (pod) | Contrôleur Windows (VM) | Écart |
| --- | --- | --- | --- |
| **RAM utilisée** | **311 Mio** | **2,3 Gio** | **~7,4× moins** |
| **RAM/CPU réservés** | **1 Gio + 500m** (Guaranteed, défaut) | **8 Gio + 4 vCPU** | **~8× moins** |
| **Démarrage jusqu'au service** | **~5 s** (pod créé → LDAP sert) | **~75 s** (VM démarrée → AD sert) | **~15× plus rapide** |
| **CPU au repos** | 0,225 cœur | ~0,04 cœur (1 % de 4 vCPU) | *Windows devant* |

### Mémoire

Le contrôleur CNDS utilise ~311 Mio au repos. L'opérateur lui pose par défaut des `requests` égales aux `limits` (QoS **Guaranteed**, `podDefaults.dc` = 1 Gio / 500m) : il n'est jamais évincé. Ces valeurs se surchargent par CR (`SambaDomain.spec.resources`). Le contrôleur Windows réserve 8 Gio et 4 vCPU en dur, quelle que soit sa charge.

Le défaut de 1 Gio laisse la marge du pic de démarrage : la provision ou la jonction (smbd, winbindd, kdc, dns et ldap en parallèle) monte à ~633 Mio, qu'un défaut à 512 Mio ferait OOMKill au boot. À l'échelle de l'empreinte **réservée** d'un seul contrôleur Windows (8 Gio), on loge ~8 contrôleurs CNDS ; rapporté à la consommation **réelle** (311 Mio), c'est ~7× moins.

### Démarrage jusqu'au service

Du démarrage du pod au contrôleur qui sert réellement — premier `ldbsearch` LDAP réussi sur le rootDSE — : ~5 s. Démarrage « à chaud », image en cache et base d'annuaire sur le PVC : c'est le temps pertinent pour un reschedule, un failover ou une mise à niveau.

Côté Windows, du démarrage de la VM à l'événement **Directory Service 1394** (« AD DS prêt ») : ~75 s, soit ~15× plus lent.

### CPU au repos

Seul axe où Windows est devant : ~0,04 cœur au repos contre 0,225 cœur pour le pod. Le surcoût vient des boucles de réconciliation de l'agent et du KCC, pas de `smbd` ; il se règle via l'intervalle de resync.

## Méthodologie

- **RAM utilisée** : `/sys/fs/cgroup/memory.current` du conteneur `samba` (pod) ; onglet *Performance* du Gestionnaire des tâches (Windows).
- **CPU au repos** : delta de `cpu.stat` `usage_usec` sur une fenêtre de 120 s (pod) ; *% d'utilisation* moyen (Windows).
- **Démarrage jusqu'au service** : premier service AD effectif après un démarrage à froid — `ldbsearch -H ldap://localhost -s base -b "" currentTime` (Samba) ; événement *Directory Service* **1394** au démarrage de la VM (Windows).
- **Réservation** : `requests`/`limits` du pod ; `spec.domain.cpu`/`memory` de la VM. Les défauts par type de pod, le QoS Guaranteed, `priorityClassName` et `runtimeClassName` (cas Kata) sont décrits dans [Installation › `podDefaults`](/fr/install/).
