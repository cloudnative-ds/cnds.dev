---
title: "Préférences (GPP) et ciblage par item (ILT)"
---

Au-delà du registre, `SambaGroupPolicy` déclare des **Group Policy Preferences** (GPP) — les réglages « Windows Settings » et « Control Panel Settings » que l'éditeur de stratégie Microsoft (GPME) produit normalement via RSAT. L'agent du pod contrôleur écrit directement le XML fidèle (`MS-GPPREF`) dans SYSVOL et enregistre l'extension côté client (CSE) dans `gPCMachineExtensionNames` / `gPCUserExtensionNames` ; `samba-tool` n'écrit pas de préférences. Chaque item porte un **Item-Level Targeting** (ILT) optionnel, le ciblage conditionnel évalué côté client.

Le modèle vit dans un `ConfigMap` (clé par défaut `preferences.json`), référencé par `spec.preferences.configMapRef` ; une clé JSON par type de préférence :

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: prefs-ing
  namespace: ad
data:
  preferences.json: |
    {
      "driveMaps": [
        { "action": "U", "letter": "P", "path": "\\\\files.corp.cnds.test\\projets",
          "label": "Projets", "persistent": true,
          "ilt": { "filters": [ {"type": "Group", "attrs": {"name": "CORP\\ingenieurs"}} ] } }
      ],
      "registry": [
        { "scope": "machine", "hive": "HKLM", "key": "SOFTWARE\\CNDS",
          "name": "Ring", "type": "REG_SZ", "value": "prod" }
      ]
    }
---
apiVersion: cnds.dev/v1alpha1
kind: SambaGroupPolicy
metadata:
  name: poste-ingenieurs
  namespace: ad
spec:
  domainRef: {name: corp}
  preferences:
    configMapRef: {name: prefs-ing}   # clé par défaut : preferences.json
  links:
    - domainRoot: true
```

## Types de préférence

| Clé JSON | Portée | Élément SYSVOL | Rôle |
| --- | --- | --- | --- |
| `driveMaps` | user | `Drives\Drives.xml` | Monte des lecteurs réseau. |
| `registry` | machine/user | `Registry\Registry.xml` | Valeurs/clés de registre (distinct de `spec.registry`, cf. ci-dessous). |
| `environment` | machine/user | `EnvironmentVariables\…` | Variables d'environnement système/utilisateur. |
| `files` | machine/user | `Files\Files.xml` | Copie/modifie/supprime des fichiers. |
| `folders` | machine/user | `Folders\Folders.xml` | Crée/modifie/supprime des dossiers. |
| `shortcuts` | machine/user | `Shortcuts\Shortcuts.xml` | Raccourcis (fichier, URL, objet shell). |
| `iniFiles` | machine/user | `IniFiles\IniFiles.xml` | Propriétés de fichiers `.ini`/`.inf`. |
| `localGroups` | machine | `Groups\Groups.xml` | Membres de groupes **locaux**. |
| `services` | machine | `Services\Services.xml` | Services NT (démarrage, action). |
| `scheduledTasks` | machine/user | `ScheduledTasks\…` | Tâches planifiées et immédiates (Task Scheduler 2.0). |
| `networkShares` | machine | `NetworkShares\…` | Partages SMB. |
| `devices` | machine | `Devices\Devices.xml` | Active/désactive des classes de périphériques. |
| `dataSources` | machine/user | `DataSources\…` | Sources de données ODBC (DSN). |
| `printers` | machine/user | `Printers\Printers.xml` | Imprimantes partagées, TCP/IP, locales. |
| `raw` | machine/user | *(selon le type)* | Passthrough générique : Regional, Start Menu, Folder Options, Power, Network Options. |

## Conventions communes à tous les types

- **`action`** : `C` \| `R` \| `U` \| `D` (Create / Replace / Update / Delete, défaut `U`). Exceptions : `devices` utilise `deviceAction`, `services` utilise `serviceAction`.
- **`scope`** : `"machine"` ou `"user"` par item (défaut selon le type). Détermine la moitié SYSVOL (`Machine\` / `User\`) et le `gPC*ExtensionNames` où la CSE est enregistrée. Les types machine-only (`localGroups`, `services`, `networkShares`, `devices`) ignorent `scope`.
- **`name`** : nom affiché de l'item dans GPME (défaut dérivé du champ principal).
- **`ilt`** : bloc de ciblage optionnel, identique sur **tous** les types (cf. [Item-Level Targeting](#item-level-targeting-iltfilters)).
- **Échappement JSON** : un `\` s'écrit `\\`. Un chemin UNC `\\srv\part` devient `"\\\\srv\\part"` (c'est du JSON dans un bloc YAML `|`).
- **Mots de passe** : le champ `cpassword` de GPP n'est **jamais** émis — son chiffrement AES est publiquement cassé (MS14-025). Les identifiants reposent sur le contexte Kerberos de l'utilisateur, pas sur un secret partagé dans SYSVOL.

## `driveMaps` — lecteurs réseau

| Champ | Valeurs | Rôle |
| --- | --- | --- |
| `path` | UNC (`\\serveur\partage`) | Cible du montage. |
| `letter` | une lettre | Lettre de lecteur. |
| `useLetter` | bool (défaut `true`) | `true` = cette lettre ; `false` = première lettre libre à partir de `letter`. |
| `label` | texte | Nom de volume. |
| `persistent` | bool (défaut `true`) | Reconnexion à l'ouverture de session. |
| `thisDrive` / `allDrives` | `NOCHANGE` (défaut) \| `HIDE` \| `SHOW` | Visibilité. |
| `userName` | texte | Identifiants alternatifs (optionnel ; pas de `cpassword`). |

## `registry` — valeurs de registre (GPP)

Préférence GPP, **distincte de `spec.registry`** : `spec.registry` écrit un `Registry.pol` (modèles d'administration, CSE `{35378EAC…}`) ; `preferences.registry` écrit des items GPP (CSE `{B087BE9D…}`) qui apparaissent dans la branche *Preferences* et acceptent un ILT par valeur.

| Champ | Valeurs | Rôle |
| --- | --- | --- |
| `hive` | `HKLM` \| `HKCU` \| `HKCR` \| `HKU` \| `HKCC` (ou `HKEY_*`) | Ruche (défaut selon `scope`). |
| `key` | chemin sans ruche | Clé (sans `/` de tête/fin). |
| `name` | texte | Nom de valeur ; vide = ne configure que la clé. |
| `type` | `REG_SZ` \| `REG_EXPAND_SZ` \| `REG_MULTI_SZ` \| `REG_DWORD` \| `REG_QWORD` \| `REG_BINARY` | Type ; vide = clé seule. |
| `value` | texte | Donnée. |
| `displayDecimal` | bool | Affiche la valeur numérique en décimal dans GPME. |
| `desc` | texte | Commentaire. |

## `environment` — variables d'environnement

| Champ | Valeurs | Rôle |
| --- | --- | --- |
| `name` | texte | Nom de la variable (requis). |
| `value` | texte | Valeur. |
| `partial` | bool | Traite `value` comme une entrée d'une liste `;` (ex. `PATH`). |

`scope: user` écrit une variable utilisateur, `scope: machine` une variable système.

## `files` — fichiers

| Champ | Valeurs | Rôle |
| --- | --- | --- |
| `fromPath` | chemin/UNC | Source (pour copie). |
| `targetPath` | chemin | Destination (requis). |
| `readOnly` / `archive` / `hidden` | bool | Attributs posés sur la cible. |
| `suppress` | bool | Ignore l'erreur si la source manque. |

## `folders` — dossiers

| Champ | Valeurs | Rôle |
| --- | --- | --- |
| `path` | chemin | Dossier (requis). |
| `readOnly` / `archive` / `hidden` | bool | Attributs. |

## `shortcuts` — raccourcis

| Champ | Valeurs | Rôle |
| --- | --- | --- |
| `shortcutPath` | chemin + nom | Emplacement du `.lnk`/`.url` (requis), ex. `%DesktopDir%\Intranet`. |
| `targetType` | `FILESYSTEM` (défaut) \| `URL` \| `SHELL` | Type de cible. |
| `targetPath` | chemin/URL/objet shell | Cible (requis pour `C|R|U`). |
| `arguments` / `startIn` | texte | Arguments, répertoire de travail (FILESYSTEM). |
| `iconPath` / `iconIndex` | texte | Icône. |
| `comment` | texte | Info-bulle. |
| `window` | `NORMAL` \| `MAX` \| `MIN` | Taille de fenêtre. |
| `shortcutKey` | texte | Raccourci clavier. |

## `iniFiles` — fichiers INI

| Champ | Valeurs | Rôle |
| --- | --- | --- |
| `path` | chemin | Fichier `.ini`/`.inf` (requis). |
| `section` | texte | Section `[…]`. |
| `property` | texte | Nom de la clé. |
| `value` | texte | Donnée. |

## `localGroups` — groupes locaux (machine)

Gère l'appartenance d'un groupe **local** du poste (cas courant : ajouter un groupe de domaine aux Administrateurs locaux).

| Champ | Valeurs | Rôle |
| --- | --- | --- |
| `groupName` | texte | Groupe local ciblé, ex. `Administrators (built-in)` (requis sauf si `groupSid`). |
| `groupSid` | SID | SID du groupe local, ex. `S-1-5-32-544` — robuste multi-langue. |
| `newName` | texte | Renomme le groupe. |
| `description` | texte | Description. |
| `deleteAllUsers` / `deleteAllGroups` | bool | Vide les membres utilisateurs/groupes avant d'appliquer `members`. |
| `members[]` | `{name, sid, action}` | Membres ; `action` = `ADD` (défaut) \| `REMOVE`. |

## `services` — services NT (machine)

| Champ | Valeurs | Rôle |
| --- | --- | --- |
| `serviceName` | texte | Nom du service (requis). |
| `serviceAction` | `NOCHANGE` (défaut) \| `START` \| `STOP` \| `RESTART` \| `RESTART_IF_REQUIRED` | Action. |
| `startupType` | `NOCHANGE` (défaut) \| `AUTOMATIC` \| `BOOT` \| `DISABLED` \| `MANUAL` \| `SYSTEM` | Démarrage. |
| `timeout` | entier (défaut `30`) | Secondes d'attente si le service est verrouillé. |
| `accountName` | texte | Compte de connexion (optionnel ; pas de `cpassword`). |
| `interact` | bool | Autorise l'interaction avec le bureau. |

## `scheduledTasks` — tâches planifiées et immédiates

Rendu par défaut au format **Task Scheduler 2.0** (`TaskV2` / `ImmediateTaskV2`) : la `Properties` embarque une définition `<Task>` complète (Principals / Settings / Actions / Triggers). C'est le format que Windows moderne exécute ; le format legacy (XP/2003) est enregistré mais jamais lancé sur Vista+ / Server 2008+.

| Champ | Valeurs | Rôle |
| --- | --- | --- |
| `name` | texte | Nom de la tâche (requis). |
| `immediate` | bool | `true` = tâche immédiate (s'exécute au prochain rafraîchissement GP via un `RegistrationTrigger`). |
| `appName` | chemin | Commande à exécuter (requis pour `C|R|U`). |
| `args` | texte | Arguments. |
| `startIn` | chemin | Répertoire de travail. |
| `comment` | texte | Description. |
| `enabled` | bool (défaut `true`) | Active la tâche. |
| `runAs` | texte | Compte d'exécution (défaut : `NT AUTHORITY\System` en machine, l'utilisateur interactif en user ; pas de `cpassword`). |
| `logonType` | `InteractiveToken` \| `S4U` \| `Password` | Type de connexion V2 (défaut selon le scope). |
| `runLevel` | `LeastPrivilege` (défaut) \| `HighestAvailable` | Élévation. |
| `legacy` | bool | `true` force l'ancien format XP/2003 (inerte sur Windows moderne). |
| `triggers[]` | voir ci-dessous | Déclencheurs d'une tâche planifiée (ignorés pour `immediate`). |

Un `triggers[]` (tâche planifiée) : `type` = `IDLE` \| `ONCE` \| `STARTUP` \| `LOGON` \| `DAILY` \| `WEEKLY` \| `MONTHLY` (requis), plus `startHour`, `startMinutes`, `beginYear`, `beginMonth`, `beginDay`, `interval`, `days` (masque Dim=1…Sam=64), `months` (masque Jan=1…Déc=2048), `week` (`FIRST`…`LAST`). Ils sont traduits en triggers Task Scheduler 2.0 (`BootTrigger`, `LogonTrigger`, `IdleTrigger`, `TimeTrigger`, `CalendarTrigger`). `action: C` crée la tâche une fois (ne fait rien si elle existe) ; `action: R` la ré-enregistre à chaque rafraîchissement.

## `networkShares` — partages SMB (machine)

| Champ | Valeurs | Rôle |
| --- | --- | --- |
| `name` | texte | Nom du partage (requis). |
| `path` | chemin | Dossier partagé (requis pour `C|R|U`). |
| `comment` | texte | Description. |
| `limitUsers` | entier | Limite d'utilisateurs simultanés ; vide = maximum. |
| `abe` | texte | Énumération basée sur l'accès (Access-Based Enumeration). |

## `devices` — périphériques (machine)

| Champ | Valeurs | Rôle |
| --- | --- | --- |
| `deviceAction` | `ENABLE` (défaut) \| `DISABLE` | Active ou désactive la classe/le type. |
| `deviceClass` | texte | Nom convivial de la classe (requis), ex. `USB Controllers`. |
| `deviceType` | texte | Nom convivial du type. |
| `deviceClassGUID` / `deviceTypeID` | texte | Identifiants précis (optionnels). |

## `dataSources` — sources de données ODBC

| Champ | Valeurs | Rôle |
| --- | --- | --- |
| `dsn` | texte | Nom de la source (requis). |
| `driver` | texte | Nom du pilote ODBC (requis). |
| `description` | texte | Description. |
| `username` | `domaine\user` (NetBIOS) | Compte (optionnel ; pas de `cpassword`). |
| `userDSN` | bool | `true` = DSN utilisateur ; `false` = DSN système. |
| `attributes[]` | `{name, value}` | Attributs propres au pilote. |

## `printers` — imprimantes

`kind` sélectionne la variante : `shared` (connexion à une imprimante partagée, défaut), `tcpip` (imprimante TCP/IP), `local` (imprimante locale). Champs communs : `action`, `path`, `default` (imprimante par défaut), `skipLocal`, `deleteAll`, `comment`, `location`, `name`, `ilt`.

| `kind` | Champs spécifiques |
| --- | --- |
| `shared` | `path` = UNC (requis), `port`, `persistent`, `userName` (pas de `cpassword`). |
| `tcpip` | `ipAddress` (requis), `useDNS`, `localName`, `path` (point d'installation du pilote), `protocol` = `PROTOCOL_RAWTCP_TYPE` (défaut) \| `PROTOCOL_LPR_TYPE`, `portNumber` (défaut 9100 RAW / 515 LPR). |
| `local` | `path` = nom du pilote (requis), `port` (ex. `LPT1:`). |

## `raw` — types « Control Panel » génériques

Les types Regional Options, Start Menu, Folder Options, Power Options et Network Options comptent des dizaines d'attributs. Ils sont exposés en **passthrough** : CNDS câble la structure (élément, CLSID, CSE, scope, chemin SYSVOL) ; les attributs `<Properties>` sont fournis tels quels, avec les noms exacts de `MS-GPPREF`.

| Champ | Valeurs | Rôle |
| --- | --- | --- |
| `type` | `regional` \| `startMenu` \| `folderOptions` \| `power` \| `networkOptions` | Famille (requis). |
| `element` | voir ci-dessous | Élément interne (défaut selon `type`). |
| `properties` | `{clé: valeur}` | Attributs de la `Properties`, noms MS-GPPREF. |
| `action`, `scope`, `name`, `ilt` | — | Comme les autres types (`action` optionnel, fondu dans `Properties`). |

Éléments par `type` : `regional` → `RegionalOptions` ; `startMenu` → `StartMenu`, `StartMenuVista` ; `folderOptions` → `GlobalFolderOptions`, `GlobalFolderOptionsVista`, `OpenWith`, `FileType` ; `power` → `GlobalPowerOptions`, `GlobalPowerOptionsV2`, `PowerScheme` ; `networkOptions` → `VPN`, `DUN`.

```json
{ "raw": [
  { "type": "folderOptions", "element": "GlobalFolderOptionsVista", "scope": "user",
    "properties": { "noHidden": "0", "fileExt": "1" } }
] }
```

> CNDS ne valide pas les noms d'attributs d'un item `raw` : ils sont écrits verbatim. Vérifiez-les contre la section MS-GPPREF du type concerné.

## Item-Level Targeting (`ilt.filters`)

Chaque filtre cible l'item conditionnellement ; l'ensemble est évalué **côté client Windows** lors du traitement de la CSE.

| Champ | Rôle |
| --- | --- |
| `type` | Nom du filtre MS-GPPREF sans le préfixe `Filter`. |
| `or` | `false` (défaut) = **ET** avec le précédent ; `true` = **OU**. |
| `not` | `true` = condition inversée. |
| `attrs` | Attributs propres au type, **noms exacts MS-GPPREF**. |
| `children` | Sous-filtres d'un `Collection` (parenthésage). |

Types de filtre (`type`) : `Group`, `User`, `Computer`, `OrgUnit`, `Site`, `Domain`, `Os`, `IpRange`, `MacRange`, `Ldap`, `Wmi`, `Registry`, `File`, `Date`, `Time`, `Language`, `Terminal`, `Portable`, `Battery`, `Cpu`, `Ram`, `Disk`, `Pcmcia`, `Dun`, `Msi`, `Variable`, `ProcMode`, `RunOnce`, `Collection` (tous les types de [MS-GPPREF] §2.2.1.22).

Exemples d'attributs : `{"type": "Group", "attrs": {"name": "CORP\\ingenieurs"}}` — n'applique l'item qu'aux membres du groupe ; `{"type": "Os", "attrs": {"version": "WIN8"}}` ; `{"type": "Computer", "attrs": {"name": "WS-*", "type": "NETBIOS"}}`. Un `Collection` groupe plusieurs filtres en un sous-ensemble parenthésé via `children`.

Pour un filtre `Group`, l'opérateur **résout automatiquement le `sid`** du groupe à partir de son `name` (via l'annuaire) et l'écrit dans le XML, comme le fait GPME. Le nom seul suffit donc, et c'est nécessaire : le CSE Windows identifie un groupe par son SID — sans lui il n'évalue pas l'appartenance et l'item est ignoré **en silence**. On peut toujours fournir un `sid` explicite (il prime). Même mécanique pour les cibles et membres de « Local Users and Groups » (groupe de domaine résolu via l'annuaire, groupe *built-in* via son SID well-known).

