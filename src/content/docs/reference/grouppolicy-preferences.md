---
title: "Preferences (GPP) and Item-Level Targeting (ILT)"
---

Beyond the registry, `SambaGroupPolicy` declares **Group Policy Preferences** (GPP) — the "Windows Settings" and "Control Panel Settings" that Microsoft's policy editor (GPME) normally produces via RSAT. The DC agent writes the faithful `MS-GPPREF` XML into SYSVOL directly and registers the client-side extension (CSE) in `gPCMachineExtensionNames` / `gPCUserExtensionNames`; `samba-tool` does not author preferences. Every item carries an optional **Item-Level Targeting** (ILT), the per-item conditional targeting evaluated on the client.

The model lives in a `ConfigMap` (default key `preferences.json`), referenced by `spec.preferences.configMapRef`; one JSON key per preference type:

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: prefs-eng
  namespace: ad
data:
  preferences.json: |
    {
      "driveMaps": [
        { "action": "U", "letter": "P", "path": "\\\\files.corp.cnds.test\\projects",
          "label": "Projects", "persistent": true,
          "ilt": { "filters": [ {"type": "Group", "attrs": {"name": "CORP\\engineers"}} ] } }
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
  name: engineering-workstations
  namespace: ad
spec:
  domainRef: {name: corp}
  preferences:
    configMapRef: {name: prefs-eng}   # default key: preferences.json
  links:
    - domainRoot: true
```

## Preference types

| JSON key | Scope | SYSVOL element | Role |
| --- | --- | --- | --- |
| `driveMaps` | user | `Drives\Drives.xml` | Map network drives. |
| `registry` | machine/user | `Registry\Registry.xml` | Registry values/keys (distinct from `spec.registry`, see below). |
| `environment` | machine/user | `EnvironmentVariables\…` | System/user environment variables. |
| `files` | machine/user | `Files\Files.xml` | Copy/modify/delete files. |
| `folders` | machine/user | `Folders\Folders.xml` | Create/modify/delete folders. |
| `shortcuts` | machine/user | `Shortcuts\Shortcuts.xml` | Shortcuts (file, URL, shell object). |
| `iniFiles` | machine/user | `IniFiles\IniFiles.xml` | `.ini`/`.inf` file properties. |
| `localGroups` | machine | `Groups\Groups.xml` | **Local** group membership. |
| `services` | machine | `Services\Services.xml` | NT services (startup, action). |
| `scheduledTasks` | machine/user | `ScheduledTasks\…` | Scheduled and immediate tasks (Task Scheduler 2.0). |
| `networkShares` | machine | `NetworkShares\…` | SMB shares. |
| `devices` | machine | `Devices\Devices.xml` | Enable/disable device classes. |
| `dataSources` | machine/user | `DataSources\…` | ODBC data sources (DSN). |
| `printers` | machine/user | `Printers\Printers.xml` | Shared, TCP/IP, local printers. |
| `raw` | machine/user | *(per type)* | Generic passthrough: Regional, Start Menu, Folder Options, Power, Network Options. |

## Conventions shared by all types

- **`action`**: `C` \| `R` \| `U` \| `D` (Create / Replace / Update / Delete, default `U`). Exceptions: `devices` uses `deviceAction`, `services` uses `serviceAction`.
- **`scope`**: `"machine"` or `"user"` per item (default per type). Selects the SYSVOL half (`Machine\` / `User\`) and the `gPC*ExtensionNames` where the CSE is registered. Machine-only types (`localGroups`, `services`, `networkShares`, `devices`) ignore `scope`.
- **`name`**: GPME display name of the item (default derived from the primary field).
- **`ilt`**: optional targeting block, identical across **all** types (see [Item-Level Targeting](#item-level-targeting-iltfilters)).
- **JSON escaping**: a `\` is written `\\`. A UNC path `\\srv\share` becomes `"\\\\srv\\share"` (JSON inside a YAML `|` block).
- **Passwords**: GPP's `cpassword` field is **never** emitted — its AES encryption is publicly broken (MS14-025). Credentials rely on the user's Kerberos context, not a shared SYSVOL secret.

## `driveMaps` — network drives

| Field | Values | Role |
| --- | --- | --- |
| `path` | UNC (`\\server\share`) | Mount target. |
| `letter` | one letter | Drive letter. |
| `useLetter` | bool (default `true`) | `true` = this letter; `false` = first free letter from `letter` up. |
| `label` | text | Volume label. |
| `persistent` | bool (default `true`) | Reconnect at logon. |
| `thisDrive` / `allDrives` | `NOCHANGE` (default) \| `HIDE` \| `SHOW` | Visibility. |
| `userName` | text | Alternate credentials (optional; no `cpassword`). |

## `registry` — registry values (GPP)

A GPP preference, **distinct from `spec.registry`**: `spec.registry` writes a `Registry.pol` (administrative templates, CSE `{35378EAC…}`); `preferences.registry` writes GPP items (CSE `{B087BE9D…}`) that appear under *Preferences* and accept a per-value ILT.

| Field | Values | Role |
| --- | --- | --- |
| `hive` | `HKLM` \| `HKCU` \| `HKCR` \| `HKU` \| `HKCC` (or `HKEY_*`) | Hive (default per `scope`). |
| `key` | path without hive | Key (no leading/trailing `/`). |
| `name` | text | Value name; empty = configure the key only. |
| `type` | `REG_SZ` \| `REG_EXPAND_SZ` \| `REG_MULTI_SZ` \| `REG_DWORD` \| `REG_QWORD` \| `REG_BINARY` | Type; empty = key only. |
| `value` | text | Data. |
| `displayDecimal` | bool | Show numeric value as decimal in GPME. |
| `desc` | text | Comment. |

## `environment` — environment variables

| Field | Values | Role |
| --- | --- | --- |
| `name` | text | Variable name (required). |
| `value` | text | Value. |
| `partial` | bool | Treat `value` as one entry of a `;` list (e.g. `PATH`). |

`scope: user` writes a user variable, `scope: machine` a system variable.

## `files` — files

| Field | Values | Role |
| --- | --- | --- |
| `fromPath` | path/UNC | Source (for copy). |
| `targetPath` | path | Destination (required). |
| `readOnly` / `archive` / `hidden` | bool | Attributes set on the target. |
| `suppress` | bool | Ignore the error if the source is missing. |

## `folders` — folders

| Field | Values | Role |
| --- | --- | --- |
| `path` | path | Folder (required). |
| `readOnly` / `archive` / `hidden` | bool | Attributes. |

## `shortcuts` — shortcuts

| Field | Values | Role |
| --- | --- | --- |
| `shortcutPath` | path + name | Location of the `.lnk`/`.url` (required), e.g. `%DesktopDir%\Intranet`. |
| `targetType` | `FILESYSTEM` (default) \| `URL` \| `SHELL` | Target type. |
| `targetPath` | path/URL/shell object | Target (required for `C|R|U`). |
| `arguments` / `startIn` | text | Arguments, working directory (FILESYSTEM). |
| `iconPath` / `iconIndex` | text | Icon. |
| `comment` | text | Tooltip. |
| `window` | `NORMAL` \| `MAX` \| `MIN` | Window size. |
| `shortcutKey` | text | Keyboard shortcut. |

## `iniFiles` — INI files

| Field | Values | Role |
| --- | --- | --- |
| `path` | path | `.ini`/`.inf` file (required). |
| `section` | text | `[…]` section. |
| `property` | text | Key name. |
| `value` | text | Data. |

## `localGroups` — local groups (machine)

Manages membership of a **local** group on the computer (common case: add a domain group to the local Administrators).

| Field | Values | Role |
| --- | --- | --- |
| `groupName` | text | Target local group, e.g. `Administrators (built-in)` (required unless `groupSid`). |
| `groupSid` | SID | Local group SID, e.g. `S-1-5-32-544` — language-robust. |
| `newName` | text | Renames the group. |
| `description` | text | Description. |
| `deleteAllUsers` / `deleteAllGroups` | bool | Empty current user/group members before applying `members`. |
| `members[]` | `{name, sid, action}` | Members; `action` = `ADD` (default) \| `REMOVE`. |

## `services` — NT services (machine)

| Field | Values | Role |
| --- | --- | --- |
| `serviceName` | text | Service name (required). |
| `serviceAction` | `NOCHANGE` (default) \| `START` \| `STOP` \| `RESTART` \| `RESTART_IF_REQUIRED` | Action. |
| `startupType` | `NOCHANGE` (default) \| `AUTOMATIC` \| `BOOT` \| `DISABLED` \| `MANUAL` \| `SYSTEM` | Startup. |
| `timeout` | integer (default `30`) | Seconds to wait if the service is locked. |
| `accountName` | text | Logon account (optional; no `cpassword`). |
| `interact` | bool | Allow desktop interaction. |

## `scheduledTasks` — scheduled and immediate tasks

Rendered by default in the **Task Scheduler 2.0** format (`TaskV2` / `ImmediateTaskV2`): the `Properties` embeds a full `<Task>` definition (Principals / Settings / Actions / Triggers). That is the format modern Windows runs; the legacy (XP/2003) format is registered but never executed on Vista+ / Server 2008+.

| Field | Values | Role |
| --- | --- | --- |
| `name` | text | Task name (required). |
| `immediate` | bool | `true` = immediate task (runs on the next GP refresh via a `RegistrationTrigger`). |
| `appName` | path | Command to run (required for `C|R|U`). |
| `args` | text | Arguments. |
| `startIn` | path | Working directory. |
| `comment` | text | Description. |
| `enabled` | bool (default `true`) | Enable the task. |
| `runAs` | text | Run-as account (default: `NT AUTHORITY\System` for machine, the interactive user for user; no `cpassword`). |
| `logonType` | `InteractiveToken` \| `S4U` \| `Password` | V2 logon type (default per scope). |
| `runLevel` | `LeastPrivilege` (default) \| `HighestAvailable` | Elevation. |
| `legacy` | bool | `true` forces the old XP/2003 format (inert on modern Windows). |
| `triggers[]` | see below | Triggers of a scheduled task (ignored for `immediate`). |

A `triggers[]` entry (scheduled task): `type` = `IDLE` \| `ONCE` \| `STARTUP` \| `LOGON` \| `DAILY` \| `WEEKLY` \| `MONTHLY` (required), plus `startHour`, `startMinutes`, `beginYear`, `beginMonth`, `beginDay`, `interval`, `days` (mask Sun=1…Sat=64), `months` (mask Jan=1…Dec=2048), `week` (`FIRST`…`LAST`). They map to Task Scheduler 2.0 triggers (`BootTrigger`, `LogonTrigger`, `IdleTrigger`, `TimeTrigger`, `CalendarTrigger`). `action: C` creates the task once (does nothing if it exists); `action: R` re-registers it on every refresh.

## `networkShares` — SMB shares (machine)

| Field | Values | Role |
| --- | --- | --- |
| `name` | text | Share name (required). |
| `path` | path | Shared folder (required for `C|R|U`). |
| `comment` | text | Description. |
| `limitUsers` | integer | Concurrent user limit; empty = maximum. |
| `abe` | text | Access-Based Enumeration. |

## `devices` — devices (machine)

| Field | Values | Role |
| --- | --- | --- |
| `deviceAction` | `ENABLE` (default) \| `DISABLE` | Enable or disable the class/type. |
| `deviceClass` | text | Class friendly name (required), e.g. `USB Controllers`. |
| `deviceType` | text | Device type friendly name. |
| `deviceClassGUID` / `deviceTypeID` | text | Precise identifiers (optional). |

## `dataSources` — ODBC data sources

| Field | Values | Role |
| --- | --- | --- |
| `dsn` | text | Data source name (required). |
| `driver` | text | ODBC driver name (required). |
| `description` | text | Description. |
| `username` | `domain\user` (NetBIOS) | Account (optional; no `cpassword`). |
| `userDSN` | bool | `true` = user DSN; `false` = system DSN. |
| `attributes[]` | `{name, value}` | Driver-specific attributes. |

## `printers` — printers

`kind` selects the variant: `shared` (connection to a shared printer, default), `tcpip` (TCP/IP printer), `local` (local printer). Common fields: `action`, `path`, `default` (default printer), `skipLocal`, `deleteAll`, `comment`, `location`, `name`, `ilt`.

| `kind` | Specific fields |
| --- | --- |
| `shared` | `path` = UNC (required), `port`, `persistent`, `userName` (no `cpassword`). |
| `tcpip` | `ipAddress` (required), `useDNS`, `localName`, `path` (driver install point), `protocol` = `PROTOCOL_RAWTCP_TYPE` (default) \| `PROTOCOL_LPR_TYPE`, `portNumber` (default 9100 RAW / 515 LPR). |
| `local` | `path` = driver name (required), `port` (e.g. `LPT1:`). |

## `raw` — generic "Control Panel" types

Regional Options, Start Menu, Folder Options, Power Options and Network Options carry dozens of attributes each. They are exposed as a **passthrough**: CNDS wires the structure (element, CLSID, CSE, scope, SYSVOL path); the `<Properties>` attributes are supplied verbatim, with the exact `MS-GPPREF` names.

| Field | Values | Role |
| --- | --- | --- |
| `type` | `regional` \| `startMenu` \| `folderOptions` \| `power` \| `networkOptions` | Family (required). |
| `element` | see below | Inner element (default per `type`). |
| `properties` | `{key: value}` | `Properties` attributes, MS-GPPREF names. |
| `action`, `scope`, `name`, `ilt` | — | As other types (`action` optional, folded into `Properties`). |

Elements per `type`: `regional` → `RegionalOptions`; `startMenu` → `StartMenu`, `StartMenuVista`; `folderOptions` → `GlobalFolderOptions`, `GlobalFolderOptionsVista`, `OpenWith`, `FileType`; `power` → `GlobalPowerOptions`, `GlobalPowerOptionsV2`, `PowerScheme`; `networkOptions` → `VPN`, `DUN`.

```json
{ "raw": [
  { "type": "folderOptions", "element": "GlobalFolderOptionsVista", "scope": "user",
    "properties": { "noHidden": "0", "fileExt": "1" } }
] }
```

> CNDS does not validate the attribute names of a `raw` item: they are written verbatim. Check them against the MS-GPPREF section of the relevant type.

## Item-Level Targeting (`ilt.filters`)

Each filter targets the item conditionally; the set is evaluated **on the Windows client** while the CSE processes.

| Field | Role |
| --- | --- |
| `type` | MS-GPPREF filter name without the `Filter` prefix. |
| `or` | `false` (default) = **AND** with the previous; `true` = **OR**. |
| `not` | `true` = inverted. |
| `attrs` | Type-specific attributes, **exact MS-GPPREF names**. |
| `children` | Sub-filters of a `Collection` (parenthesising). |

Filter types (`type`): `Group`, `User`, `Computer`, `OrgUnit`, `Site`, `Domain`, `Os`, `IpRange`, `MacRange`, `Ldap`, `Wmi`, `Registry`, `File`, `Date`, `Time`, `Language`, `Terminal`, `Portable`, `Battery`, `Cpu`, `Ram`, `Disk`, `Pcmcia`, `Dun`, `Msi`, `Variable`, `ProcMode`, `RunOnce`, `Collection` (all types from [MS-GPPREF] §2.2.1.22).

Example attributes: `{"type": "Group", "attrs": {"name": "CORP\\engineers"}}` — applies the item only to group members; `{"type": "Os", "attrs": {"version": "WIN8"}}`; `{"type": "Computer", "attrs": {"name": "WS-*", "type": "NETBIOS"}}`. A `Collection` groups several filters into a parenthesised subset via `children`.

For a `Group` filter the operator **resolves the group's `sid` automatically** from its `name` (via the directory) and writes it into the XML, as GPME does. The name alone is therefore enough — and it has to be: the Windows CSE identifies a group by its SID, so without one it never evaluates membership and the item is **silently skipped**. An explicit `sid` may still be supplied (it wins). The same applies to "Local Users and Groups" targets and members (a domain group resolved via the directory, a built-in group via its well-known SID).

