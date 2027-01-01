---
title: "SambaFileServer"
---

`SambaFileServer` (`cnds.dev/v1alpha1`, nom court `sfs`) déploie un serveur de fichiers SMB **membre** d'un domaine : il n'héberge aucune copie de l'annuaire, il demande au DC les tickets Kerberos et l'appartenance aux groupes, et sert des partages dont les droits suivent des groupes AD.

## Deux sources de domaine

Exactement une des deux :

- **`domainRef`** : un `SambaDomain` géré par cet opérateur, dans le même namespace.
- **`externalDomain`** : un domaine géré ailleurs, rejoint avec des identifiants d'un Secret.

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaFileServer
metadata:
  name: files
  namespace: ad
spec:
  domainRef:  # OU externalDomain ci-dessous
    name: corp
  shares:
    - name: projets
      storage:
        size: 5Gi
      readWriteGroups: [{name: ingenieurs}]
      readOnlyGroups:  [{name: stagiaires}]
```

Domaine externe :

```yaml
spec:
  externalDomain:
    realm: CORP.EXAMPLE.ORG
    netbiosName: CORP
    dcAddresses: [192.168.10.10]    # DNS/DC que le membre interroge
    joinSecretRef:  # clés: username, password (consommées une fois)
      name: join-creds
```

## Champs

| Champ | Description |
| --- | --- |
| `domainRef` / `externalDomain` | Source du domaine (exactement une ; règle d'admission). |
| `shares[].name` | Nom du partage et de son répertoire. |
| `hibernation` | `true` supprime le pod du serveur de fichiers et **garde les PVC** des partages ; retirer le champ recrée le pod sur ses volumes. Voir [Hibernation](/fr/lifecycle/#hibernation). |
| `shares[].storage` | Volume du partage (`ReadWriteOnce`). Conservé à la suppression du serveur. |
| `shares[].storage.size` | Taille du volume du partage (défaut **2Gi**). |
| `shares[].storage.storageClassName` | Classe de stockage du volume du partage (défaut : classe par défaut du cluster). |
| `shares[].readWriteGroups` | Groupes AD en lecture-écriture. |
| `shares[].readOnlyGroups` | Groupes AD en lecture seule. |
| `replicas` | Nombre de pods serveur de fichiers (défaut `1`). Mono-réplique en v0.1. |
| `security.profile` / `security.overrides` | `Hardened` (défaut) ou `Compatible`, + surcharges `smb.conf`. Les paramètres qui **exécutent des commandes** (`root preexec`, `panic action`…) et les noms de partage réservés (`global`, `homes`) sont **refusés** ; une surcharge qui affaiblit un paramètre durci lève `SecurityProfileWeakened`. |
| `network.dcAddressing` | `LoadBalancer` (défaut) ou `ClusterIP` : type du Service du serveur, dont l'adresse est enregistrée dans la zone AD. |
| `network.dcService` / `dcServiceOverrides[]` | `annotations`, `labels`, `loadBalancerClass` du Service (p. ex. fixer l'IP via `lbipam.cilium.io/ips`). Voir [DNS du domaine](/fr/dns/#fixer-lip-du-dc). |
| `scheduling`, `resources`, `image` | Comme pour `SambaDomain`. |

## Fonctionnement

- Le serveur rejoint le domaine en Kerberos (le profil durci bloque NTLM). Pour un domaine **Managed**, le join utilise un compte délégué à privilège minimal (`cnds-joiner`) plutôt qu'Administrator : le compte machine atterrit dans une OU `machines` dédiée, puis l'agent du DC neutralise le compte de join (propriétaire basculé vers Domain Admins, droits du joiner retirés). Pour un domaine **Detached** — ou via l'annotation de secours `cnds.dev/join-with-admin` — le join utilise Administrator, signalé par un Event `AdministratorJoin`.
- Le compte machine persiste sur un volume d'état ; le mot de passe n'est pas relu. S'il **perd son état** (PVC supprimé) ou si le CR est recréé sous le même nom, l'opérateur ré-active le bootstrap et l'agent nettoie le compte résiduel pour que le serveur **rejoigne** proprement.
- Il est joignable par un **Service** ; son nom AD (`<nom>.<realm>`) est enregistré sur l'adresse du Service. Les clients s'authentifient en Kerberos.
- Les droits de chaque partage sont posés en ACL NT (`user.NTACL`) à partir des groupes déclarés : un membre de `readWriteGroups` écrit, un membre de `readOnlyGroups` lit seulement, les autres sont refusés.
- Sans privilège (7 capabilities), comme le DC.

## Statut

| Condition | Signification |
| --- | --- |
| `Ready` | Le serveur sert ses partages. |
| `Joined` | Le serveur est membre du domaine. |
| `SecurityProfileWeakened` | Une surcharge affaiblit un paramètre du profil `Hardened`. La comparaison normalise les synonymes Samba (p. ex. `min protocol` pour `server min protocol`) sur les paramètres sensibles, afin qu'un alias ne contourne pas la détection. |

`status.address` donne l'adresse du Service, `status.realm` le realm rejoint, `status.shares` les partages servis.

`status.hostname` (dNSHostName, p. ex. `files.corp.example.org`) et `status.netbiosName` (p. ex. `FILES`) exposent l'**identité Active Directory** du membre, distincte du nom d'objet Kubernetes (`corp-fs-files-0`) — voir [Nommage et identité AD](/fr/naming-identity/).

## Vérifier

Depuis une machine jointe au domaine (qui utilise le contrôleur comme serveur DNS), accédez au partage par son **nom AD** (`<nom>.<realm>`). L'accès est **Kerberos** — un ticket `cifs/<nom>.<realm>` est émis, jamais NTLM. Un membre d'un `readWriteGroups` écrit, un membre d'un `readOnlyGroups` lit seulement :

```powershell
New-Item \\files.corp.example.org\projets\test.txt   # écriture (membre readWriteGroups)
klist                                                 # Server: cifs/files.corp.example.org
```

Supprimer un `SambaFileServer` retire le pod, le Service, la configuration et le volume d'état, mais conserve les volumes des partages : les données survivent.
