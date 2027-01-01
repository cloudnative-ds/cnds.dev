---
title: "SambaGroupPolicy"
---

`SambaGroupPolicy` (`cnds.dev/v1alpha1`, nom court `sgp`) déclare une stratégie de groupe (GPO) et ses liens. Elle est appliquée par l'agent du pod contrôleur, et n'est disponible que sur un domaine `Managed`.

## Exemple

Les réglages vivent dans un `ConfigMap` (format de `samba-tool gpo load`), pas dans la CR :

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: baseline-pol
  namespace: ad
data:
  policy.json: |
    [
      {"keyname":"Software\\Policies\\Mozilla\\Firefox","valuename":"Homepage","class":"USER","type":"REG_SZ","data":"https://intranet"},
      {"keyname":"Software\\Policies\\Microsoft\\Windows\\WindowsUpdate","valuename":"NoAutoUpdate","class":"MACHINE","type":"REG_DWORD","data":0}
    ]
---
apiVersion: cnds.dev/v1alpha1
kind: SambaGroupPolicy
metadata:
  name: baseline
  namespace: ad
spec:
  domainRef:
    name: corp
  displayName: Baseline
  registry:
    configMapRef:  # clé par défaut : policy.json
      name: baseline-pol
  links:
    - ouRef:  # ou - domainRoot: true
        name: workstations
```

## Champs

| Champ | Description |
| --- | --- |
| `domainRef` | Le `SambaDomain` (Managed) cible. |
| `displayName` | Nom affiché de la GPO (défaut : `metadata.name`). |
| `registry.configMapRef` / `registry.key` | ConfigMap portant le JSON des entrées de registre (clé par défaut `policy.json`). Absent = GPO vide. |
| `links[].ouRef` / `links[].domainRoot` / `links[].rootOU` | Conteneurs liés : une OU `SambaOrganizationalUnit` (`ouRef`), la racine du domaine (`domainRoot: true`), ou l'OU racine managée `OU=<spec.directory.rootOU>` (`rootOU: true`). L'ensemble déclaré est imposé. |
| `deletionPolicy` | `Delete` (défaut) supprime la GPO et ses liens ; `Orphan` la laisse. |

### Format d'une entrée de registre

```json
{"keyname":"Software\\Policies\\...","valuename":"X","class":"MACHINE|USER|BOTH","type":"REG_SZ","data":...}
```

Types : `REG_SZ`, `REG_EXPAND_SZ`, `REG_DWORD`, `REG_QWORD`, `REG_BINARY` (liste d'octets), `REG_MULTI_SZ` (liste de chaînes). `class` répartit l'entrée entre `Machine/` et `User/` dans la GPO.


## Préférences et gestion avancée

Les Group Policy Preferences (GPP) et l'Item-Level Targeting (ILT) — 19 types de préférences — sont décrits sur une page dédiée : **[Préférences (GPP)](/fr/reference/grouppolicy-preferences/)**.

La gestion des GPO créées hors de l'opérateur, leur adoption (`adoptGUID`), le tatouage du registre et les options de sécurité typées : **[GPO hors opérateur, adoption et durcissement](/fr/reference/grouppolicy-adoption/)**.
## Statut

| Champ | Description |
| --- | --- |
| `guid` | GUID de la GPO (`{UPPER-HEX}`), fixé à la création. |
| `dn` | DN du `groupPolicyContainer`. |
| `version` | Version appliquée (`GPT.INI` / `versionNumber`). Les compteurs ordinateur et utilisateur sont incrémentés indépendamment : une modification ne touchant qu'une classe n'incrémente que son compteur. |
| `machineContentHash` / `userContentHash` | Hash du `Registry.pol` rendu par classe. |
| `contentHash` | Empreinte du `Registry.pol` rendu ; le contenu n'est réécrit — et `version` incrémentée — que lorsqu'il change. |
| `links` | Conteneurs actuellement liés. |
| `conditions` | `Ready`. |


## Vérifier l'application

L'application effective se vérifie sur un poste Windows joint au domaine (`gpupdate /force`, `gpresult /r`) ; sur un membre Linux, `samba-gpupdate --rsop`.
