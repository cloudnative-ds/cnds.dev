---
title: "Modèle de sécurité"
---

Un contrôleur de domaine est un actif **Tier 0** : qui le contrôle peut lire la clé `krbtgt` et usurper n'importe quel compte. CNDS est conçu pour que l'opérateur, lui, **ne détienne aucun pouvoir de domaine**.

![Modèle de sécurité : l'opérateur gère le cycle de vie (pods, PVC, Services, certificats) mais ne peut ni exécuter dans un pod, ni lire un Secret, ni détenir d'identifiants AD ; son seul canal vers le DC est l'API de statut en lecture seule. Le pod contrôleur et les acteurs qui restent Tier 0.](/assets/security-model.svg)

## Ce que l'opérateur peut et ne peut pas faire

| | L'opérateur |
| --- | --- |
| Droits à l'échelle du cluster | **Aucun.** Il n'agit que dans les namespaces listés dans `WATCH_NAMESPACES`, par RoleBinding. |
| Exécuter une commande dans un pod (`pods/exec`) | **Jamais**, y compris dans les pods DC. |
| Lire un Secret | **Jamais.** Il peut créer le Secret d'amorçage généré et supprimer ceux qu'il possède. |
| Identifiants AD | **Aucun.** Il ne connaît ni le mot de passe Administrator, ni un compte de service. |
| Canal vers un DC | L'API `/status` de l'agent du pod : HTTP en lecture seule, sans secret (phase, SID, version). |
| Cycle de vie | Il crée, recrée et supprime pods, Services, volumes et certificats. |

L'agent du pod DC, livré dans l'image de l'opérateur, fait l'amorçage du domaine et lance Samba. Il ne provisionne qu'une fois, sur un volume vide, et seulement sur consigne de l'opérateur.

## Ce qui reste Tier 0

Comme pour une VM AD et son hyperviseur, ces acteurs ont un accès complet au domaine. Il faut les traiter comme des admins du domaine :

- les administrateurs du cluster ;
- quiconque peut créer un pod dans le namespace du DC, ou y lire ses Secrets ;
- root sur les nœuds où tourne un DC, et l'administration du stockage (volumes, snapshots).

Recommandations :

- un **namespace dédié** par domaine, où seuls l'opérateur et les admins du domaine ont des droits ;
- des **nœuds dédiés** (`spec.scheduling`) si votre politique l'exige ;
- les **journaux d'audit** de l'API server surveillés pour `pods/exec` et les lectures de Secrets dans ce namespace ;
- un **mot de passe Administrator à changer** après la création du domaine, et le Secret d'amorçage à supprimer : il ne sert qu'à la première provision.

<a id="modes-de-gestion"></a>

## Écriture dans l'annuaire : Managed contre Detached

Le mode de gestion décide qui écrit dans l'annuaire (voir [Modes de gestion](/fr/modes-de-gestion/) pour la matrice complète). Côté sécurité, l'essentiel tient en une règle : en `Detached`, aucune ressource Kubernetes n'écrit dans l'annuaire ; en `Managed`, seul l'agent du pod contrôleur le fait, jamais l'opérateur.

On peut **détacher** un domaine géré (`Managed` → `Detached`), jamais l'inverse : une règle d'admission refuse `Detached` → `Managed`. Elle protège d'une modification accidentelle, ou d'un compte qui n'a que le droit de modifier la ressource. Elle ne protège pas d'un admin du namespace : en supprimant le domaine puis en le recréant en `Managed` sur un volume conservé (`Retain`), il retrouve la gestion. Ce n'est pas une faille, car un admin du namespace est Tier 0 de toute façon — mais réservez `update` et `delete` sur `sambadomains` aux admins du domaine.

## Mot de passe Administrator

Le Secret (`adminPasswordSecretRef`, ou `<domaine>-admin` s'il est généré) **provisionne** le domaine (premier pod DC, les suivants ne le montent pas) et reste **requis** par plusieurs opérations qui s'authentifient en Administrator :

- la **sauvegarde** (`samba-tool domain backup online`) et la **restauration** ;
- le **join** des membres (serveurs de fichiers, RADIUS, provider gMSA) en mode **Detached**, ou en Managed via l'annotation de secours `cnds.dev/join-with-admin`.

En mode **Managed**, le join des serveurs de fichiers n'utilise pas Administrator mais un compte de join délégué à privilège minimal.

:::caution[Ne supprimez pas ce Secret à la légère]
Tant que vous utilisez la **sauvegarde**, la **restauration** ou un domaine **Detached**, le Secret doit rester présent et **à jour**. Si vous changez le mot de passe Administrator dans l'annuaire (`samba-tool user setpassword`, RSAT), **mettez le Secret à jour en conséquence** : sinon backup et restore s'authentifieront avec une valeur périmée. L'opérateur ne **lit** jamais ce Secret et ne peut donc pas détecter la dérive.
:::

Avec `reclaimPolicy: Retain`, conservez aussi ce mot de passe hors du cluster : c'est lui qui donne accès au volume conservé.

## Profil de durcissement (`spec.security.profile`)

Un domaine est livré en **`Hardened`** par défaut. Le profil est un jeu fixe de paramètres Samba
`[global]` que l'opérateur applique au DC (et, sans les lignes LDAP/NTLM, aux serveurs membres) —
c'est le « profil durci » vers lequel pointe le guide de [démarrage](/fr/getting-started/).

| Paramètre | Hardened | Effet |
| --- | --- | --- |
| `ntlm auth` | `disabled` | Pas de NTLM (v1/v2) — Kerberos uniquement. |
| `server min protocol` | `SMB3_11` | Pas de SMB1/SMB2 ; plancher SMB 3.1.1. |
| `server signing` / `server smb encrypt` | `mandatory` / `required` | Signature et chiffrement SMB imposés. |
| `disable netbios` + `smb ports` | `yes` + `445` | Pas de NetBIOS, pas de port 139. |
| `ldap server require strong auth` | `yes` | Simple bind LDAP **autorisé en LDAPS**, refusé en clair. |
| `restrict anonymous` | `2` | Pas d'énumération anonyme. |
| `kerberos encryption types` | `strong` | AES seulement ; RC4/DES refusés. |

**Ce que Hardened casse** — tout ce qui dépend de NTLM ou du SMB hérité :

- les services qui s'authentifient en **NTLM** plutôt qu'en Kerberos : connexion par **adresse IP ou
  nom NetBIOS nu** (pas de SPN → repli NTLM), vieilles applis métier câblées NTLM, certaines
  **imprimantes / MFP** réseau, et **Windows antérieur à 2008** ;
- les clients **SMB1 / CIFS**, et tout ce qui ne peut pas signer et chiffrer SMB3 ;
- les simple binds **LDAP en clair** (port 389 sans TLS).

Ce qui n'est **pas** cassé, contrairement à une crainte répandue : le **simple bind LDAP en LDAPS
est autorisé** (`ldap server require strong auth = yes` ne rejette que les binds SASL sans channel
binding et les binds en clair — une appli qui bind en LDAPS continue de marcher) ; le logon Kerberos
et la [jonction Windows](/fr/join-windows/) (compte en forme UPN) ; et tout service géré par CNDS.

Posez **`spec.security.profile: Compatible`** pour lever ces réglages quand un client hérité ne
vous laisse pas le choix — il réactive NTLM, le SMB ancien et NetBIOS. C'est un affaiblissement
délibéré : l'opérateur lève alors une condition **`SecurityProfileWeakened`** pour garder le
compromis visible dans le `status`. Préférez corriger le client (FQDN au lieu d'IP, Kerberos, SMB3)
plutôt qu'affaiblir tout le domaine.

## Pod Security Admission et OpenShift

Les pods d'infrastructure de CNDS n'utilisent **aucun conteneur privilégié**, **aucun namespace hôte** (`hostNetwork`, `hostPID`, `hostIPC`) et **aucun volume de type `hostPath`**. En revanche, Samba a besoin de tourner en **root** dans son conteneur avec un jeu **restreint et explicite** de capabilities Linux — `CHOWN`, `DAC_OVERRIDE`, `FOWNER`, `SETUID`, `SETGID`, `NET_BIND_SERVICE`, `KILL` — pour gérer la propriété des fichiers et l'impersonation SMB. Toutes les autres capabilities sont systématiquement retirées (`drop: ALL`), `allowPrivilegeEscalation` est à `false` et le profil seccomp est `RuntimeDefault`.

| Composant | Utilisateur | Capabilities ajoutées | Niveau requis |
| --- | --- | --- | --- |
| Opérateur, et les satellites (passerelle de fédération, serveur RADIUS, serveur/miroir de mise à jour, révocation, sauvegarde) | non-root | aucune (`drop: ALL`) | `restricted` |
| Contrôleur de domaine, serveur de fichiers, conteneurs de **join** | root | les 7 ci-dessus | `privileged` |

### Pod Security Admission (Kubernetes)

Les pods DC/serveur de fichiers/join ajoutant des capabilities au-delà de `NET_BIND_SERVICE`, ils ne satisfont **ni `baseline` ni `restricted`** : leur namespace doit être au niveau PSA **`privileged`** (ce qui signifie « PSA ne restreint pas ce namespace », et **non** un conteneur privilégié). Le chart pose ces labels sur les namespaces qu'il crée (`createNamespaces`) :

```yaml
podSecurity:
  enforce: privileged   # minimum qui laisse démarrer le DC
  warn: baseline        # l'API server journalise ce qui dépasse
  audit: baseline
```

Le namespace de l'opérateur, lui, peut rester `restricted`. Pour un namespace de domaine que vous créez vous-même (hors `createNamespaces`), posez-y le label : `kubectl label ns <domaine> pod-security.kubernetes.io/enforce=privileged`.

### OpenShift (SecurityContextConstraints)

Sur OpenShift, la SCC `restricted-v2` par défaut refuse les pods DC (root + capabilities). Activez l'intégration pour que le chart installe une SCC dédiée — mêmes capabilities, `RunAsAny`, sans conteneur privilégié ni namespace hôte — liée aux ServiceAccounts des namespaces de domaine :

```yaml
openshift:
  enabled: true
```

Les ServiceAccounts des pods DC/serveur de fichiers/join sont créés par domaine au runtime (noms dynamiques), aussi la SCC est-elle accordée au **groupe de ServiceAccounts** de chaque namespace de `createNamespaces` — réservez donc ces namespaces aux charges CNDS.

## Limitations connues

### Secret admin planté avant la première provision

Quand le mot de passe est généré (pas d'`adminPasswordSecretRef`), l'opérateur crée `<domaine>-admin` avec `create`. Comme il ne lit jamais les Secrets, il ne peut pas vérifier qu'un Secret `<domaine>-admin` déjà présent est bien le sien : sur `AlreadyExists`, il le réutilise. Un principal disposant de `secrets:create` (même sans `secrets:get`) dans le namespace du domaine, avant la toute première provision, peut donc y planter un mot de passe Administrator qu'il connaît.

La parade relève du RBAC : **réservez `secrets:create` dans le namespace du domaine à l'opérateur et aux admins du domaine**, et surveillez les créations de Secrets dans les journaux d'audit. Dans le modèle « namespace dédié », quiconque peut créer un objet dans le namespace d'un DC est déjà Tier 0 (voir [Ce qui reste Tier 0](#ce-qui-reste-tier-0)).

### API de statut de l'agent sur `:9100`

Chaque agent de DC sert une API HTTP non authentifiée sur `:9100`, que l'opérateur interroge. Elle est en **lecture seule** : un `GET` de statut renvoie la phase, les erreurs, le SID du domaine et l'état de réplication/FSMO. Aucun ordre n'y transite. Un pod voisin dans le namespace du domaine peut donc lire ces informations — divulgation, pas de prise de contrôle.

Pour un modèle multi-tenant où cette divulgation pose problème, placez l'opérateur et les agents en mTLS avec la CA du domaine. Une NetworkPolicy sur `:9100` est déconseillée sur les pods DC : dès qu'une politique sélectionne un pod, tout port non listé est refusé, et il faut énumérer tous les ports AD, plage RPC dynamique comprise ; un oubli casse le domaine.
