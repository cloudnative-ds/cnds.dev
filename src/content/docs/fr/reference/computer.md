---
title: "SambaComputer"
---

`SambaComputer` (`cnds.dev/v1alpha1`, nom court `scomp`) déclare un **compte machine** et fait émettre par l'agent du contrôleur un **blob Offline Domain Join (ODJ)** dans un Secret, pour qu'une machine rejoigne le domaine **hors-ligne** — premier démarrage d'une VM, image dorée, air-gap — sans identifiant interactif et sans NTLM. Mode **Managed** uniquement.

Pour un poste unitaire avec accès réseau, préférez le [join en ligne Kerberos](/fr/join-windows/) : la machine se joint elle-même, sans rien pré-provisionner. `SambaComputer` cible le provisioning **hors-ligne** et **de masse**.

## Exemple

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaComputer
metadata:
  name: poste01
  namespace: ad
spec:
  domainRef:
    name: corp
  name: POSTE01                 # nom NetBIOS de la machine
  ouRef:
    name: workstations          # facultatif : OU où créer le compte
  odjBlobSecretName: poste01-odj
```

## Champs de `spec`

| Champ | Défaut | Description |
| --- | --- | --- |
| `domainRef` | requis | Le `SambaDomain` (Managed) cible. |
| `name` | requis | Nom NetBIOS de la machine (≤15 caractères), immuable. Le compte est `NAME$`, le dNSHostName `name.<zone>`. |
| `ouRef` | — | `SambaOrganizationalUnit` où créer le compte machine ; absent, il va sous l'OU racine managée. Liez-y des GPO pour qu'elles s'appliquent à la machine. |
| `odjBlobSecretName` | requis | Secret où l'agent écrit le blob ODJ (clé `odj.blob`). L'agent l'écrit par delete+create et pose lui-même l'owner-reference ; l'opérateur ne le lit jamais. |
| `deletionPolicy` | `Delete` | `Delete` supprime le compte machine à la suppression de la ressource ; `Orphan` le laisse. |

## Statut

| Champ | Description |
| --- | --- |
| `netbiosName` | Nom NetBIOS / sAMAccountName du compte (`NAME$`). |
| `blobSecretRef` | Secret portant le blob ODJ, une fois écrit. |
| `objectGUID` / `dn` | Identité annuaire du compte machine. |
| `conditions` | `Ready` quand le compte et le blob sont provisionnés. |

## Consommer le blob (VM Windows)

Le Secret porte le blob ODJ (clé `odj.blob`). Côté Windows il s'applique au **provisioning**, pas par un simple montage de fichier :

- **VM KubeVirt** : exposez le Secret en volume `sysprep` ou `cloudInitConfigDrive` ; un script de premier démarrage (cloudbase-init) exécute `djoin /requestODJ /loadfile <blob> /windowspath C:\Windows /localos`, ou le réglage *OfflineDomainJoin* de l'unattend l'applique.
- Au redémarrage, la machine monte son canal sécurisé en Kerberos.

## Vérifier

Après le premier démarrage, la machine est jointe **hors-ligne** : elle n'a pas encore contacté le contrôleur. Le canal sécurisé s'établit au **premier contact** avec le domaine — la machine doit utiliser le contrôleur comme serveur DNS. Vérifiez depuis la machine :

```powershell
nltest /sc_verify:corp.example.org   # Trust Verification Status = NERR_Success
Test-ComputerSecureChannel           # True
```

Le canal, comme tout le reste (`gpupdate`, accès SYSVOL, tickets `klist`), passe par **Kerberos — jamais NTLM**, donc fonctionne contre un domaine `Hardened`. Si `Test-ComputerSecureChannel` renvoie `False` avant tout contact avec le contrôleur, `nltest /sc_reset:corp.example.org` force l'établissement du canal.

## Fonctionnement et sécurité

- L'agent du contrôleur (le détenteur du rôle PDC) crée le compte et génère le blob avec `net offlinejoin provision`, authentifié en **Kerberos sous l'identité machine du contrôleur** (`-P --use-kerberos=required`) : aucun mot de passe admin, aucun NTLM — compatible profil `Hardened`. Il délègue au préalable, de façon idempotente, le droit *create computer* sur l'OU cible à Enterprise Domain Controllers.
- Le blob est **à usage unique** : il contient le mot de passe du compte machine. Il est écrit une seule fois ; une fois qu'une machine l'a consommé, elle possède le compte et tourne son propre mot de passe. **Pour un blob neuf, supprimez puis recréez la `SambaComputer`** — ne réutilisez jamais le même blob sur deux machines (la seconde invaliderait le canal de la première).
- L'opérateur ne lit jamais le Secret ; l'agent in-DC fait toutes les écritures d'annuaire. Voir [Modèle de sécurité](/fr/security/).

## À grande échelle et VDI

Un blob = un compte = une machine, jamais partagé. Pour une flotte, déclarez autant de `SambaComputer` que de machines → autant de Secrets → autant de VM qui se joignent au premier démarrage, en GitOps. Un broker VDI (Citrix MCS, VMware Horizon) ne passe pas par `SambaComputer` : il provisionne ses propres comptes machine contre le domaine avec son compte de service délégué.

## Voir aussi

- [Rejoindre un poste Windows](/fr/join-windows/) — join en ligne Kerberos, le chemin recommandé pour un poste unitaire.
- [Objets d'annuaire](/fr/reference/directory/) — utilisateurs, groupes, OU, DNS.
