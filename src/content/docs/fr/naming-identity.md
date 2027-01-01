---
title: "Nommage et identité AD"
---

Un même composant a **deux noms** : son nom d'**objet Kubernetes** (ce que montre `kubectl`) et son identité **Active Directory** (ce que montrent `samba-tool`, la réplication, Kerberos). Les deux sont découplés. Cette page décrit la convention de nommage Kubernetes, le mécanisme qui fixe l'identité AD, et comment lire la correspondance entre les deux.

## Convention de nommage Kubernetes

Tous les objets dérivés d'une ressource portent un nom préfixé par le domaine :

```
<domaine>-<rôle>-<nom>[-<index>]
```

| Rôle | Ressource | Exemple d'objets | Cap du `<nom>` |
| --- | --- | --- | --- |
| `dc` (nom du *set*) | `SambaDomain` | `corp-dc-0` (Pod, PVC, Service, Certificate) | set ≤ 13 |
| `fs` | `SambaFileServer` | `corp-fs-files-0` (Pod), `corp-fs-files` (Service) | ≤ 15 |
| `ces` | `SambaCertEnrollment` | `corp-ces-enroll` (Deployment, Service) | ≤ 20 |
| `rad` | `SambaRadius` | `corp-rad-wifi` (Deployment, Service) | ≤ 15 |
| `gmsa` | `SambaGMSA` | `corp-gmsa-sql` (Deployment du fournisseur de keytab) | ≤ 15 |

Pour un serveur de fichiers, les volumes de partage ajoutent un suffixe stable et anti-collision :
`<domaine>-fs-<nom>-sh-<slug>`, où `<slug>` = nom du partage normalisé + 6 caractères de hash (deux partages de noms voisins ne peuvent pas entrer en collision).

### Plafond de 13 caractères sur le nom de domaine

Le nom du `SambaDomain` préfixe tous les objets dérivés, et un nom de Service Kubernetes est un label DNS limité à 63 caractères (RFC 1123). Dans le pire cas (`<domaine>-ces-<nom 20>` ou `<domaine>-<set 13>-<index>`), un domaine de 13 caractères garde tous les noms dérivés sous 63 avec de la marge. L'admission rejette un `metadata.name` plus long :

```
metadata.name must be at most 13 characters: it prefixes every derived object name…
```

Ce message n'apparaît qu'une fois l'objet valide par ailleurs : une règle `x-kubernetes-validations` s'évalue après la validation structurelle, donc un défaut comme un `spec.tls` manquant est signalé d'abord.

## Identité AD : l'override du hostname

Le nom d'objet k8s (`corp-fs-files-0`) ne doit **pas** devenir le nom machine dans l'annuaire. On fixe donc explicitement le **hostname** du pod (`pod.spec.hostname`) à une valeur stable et lisible (`files`, `dc-0`). Samba en dérive :

- le **compte machine** / nom **NetBIOS** : `FILES`, `DC-0` (le hostname en majuscules, ≤ 15 car.) ;
- le **dNSHostName** : `files.<zone>`, `dc-0.<zone>` ;
- les **SPN Kerberos** : `host/files`, `cifs/files.<zone>`, etc.

Sans cet override, l'identité AD prendrait le nom de pod, qui change à chaque recréation. L'identité fixée est stable et prévisible, et les SPN Kerberos sont déterministes : un ticket `cifs/files.<zone>` reste valide d'une recréation à l'autre.

### Garde-fous

| Risque | Garde-fou |
| --- | --- |
| Deux membres au **même hostname** → collision de compte machine AD | Noms cappés ≤ 15 et **uniques** par ressource. |
| Incohérence **hostname ↔ dNSHostName ↔ SPN ↔ enregistrement DNS** → échec Kerberos (`KRB_AP_ERR_*`) | L'opérateur aligne les quatre : hostname = `<nom>`, dNSHostName = `<nom>.<zone>`, SPN dérivés, enregistrement A sur l'adresse du Service. |
| `spec.hostname` seul **n'est pas résolvable** par les autres pods via le DNS du cluster | Inutile ici : les clients résolvent `files.<zone>` via le **DNS Active Directory** (le DC), pas le DNS kube. L'override sert l'identité AD, pas la découverte kube. |
| **Changer** le hostname d'un membre existant = nouveau compte machine (l'ancien orphelin) + re-join | Le hostname est dérivé du **nom de ressource immuable** → stable à vie. |

## Lire la correspondance k8s ↔ AD

Depuis le découplage, le `.status` publie la projection AD, pour traduire les deux vues sans `kubectl exec`.

### Membres (`SambaFileServer`)

```console
$ kubectl get sambafileserver files -o jsonpath='{.status.hostname} / {.status.netbiosName}'
files.corp.example.org / FILES
```

| Champ | Contenu |
| --- | --- |
| `status.hostname` | dNSHostName du membre dans la zone AD. |
| `status.netbiosName` | Nom NetBIOS du compte machine. |

### Contrôleurs de domaine (`SambaDomain`)

Chaque entrée de `status.domainControllers[]` relie le **Pod** à l'**identité AD** et aux **rôles FSMO** qu'il porte :

```console
$ kubectl get sambadomain corp -o jsonpath='{range .status.domainControllers[*]}{.name} → {.netbiosName} / {.hostname}  fsmo={.fsmoRoles}{"\n"}{end}'
corp-dc-0 → DC-0 / dc-0.corp.example.org  fsmo=["schema","infrastructure","rid","pdc","naming","domaindns","forestdns"]
```

| Champ | Contenu |
| --- | --- |
| `name` | Nom du **Pod** (vue Kubernetes). |
| `netbiosName` | Nom **NetBIOS** du DC (vue AD). |
| `hostname` | **dNSHostName** du DC. |
| `fsmoRoles` | Rôles FSMO détenus — donc « quel Pod ne pas drainer à la légère ». |

Les rôles FSMO sont **aussi** reflétés en labels sur le Pod à chaque instant, pour cibler `kubectl get pod -l …`.

## Disponibilité des DC (PodDisruptionBudget)

En **multi-DC**, l'opérateur crée un `PodDisruptionBudget` `maxUnavailable=1` (sélecteur = labels DC) : un drain de nœud ne descend **qu'un DC à la fois**, le domaine reste disponible. En **single-DC**, **aucun PDB** n'est créé — il bloquerait tout drain volontaire du seul nœud — et il est supprimé si le domaine repasse à un seul DC. Voir [SambaDomain](/fr/reference/sambadomain/).
