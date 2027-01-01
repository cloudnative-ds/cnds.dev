---
title: "LAPS (mot de passe administrateur local)"
---

Windows LAPS fait tourner le mot de passe du compte **administrateur local** de chaque poste et le sauvegarde dans l'objet ordinateur du poste, dans l'annuaire. Chaque machine a ainsi un mot de passe admin local **unique et renouvelé**, au lieu d'un secret commun rejouable d'un poste à l'autre.

Le client Windows LAPS est **intégré** à Windows (Server 2019/2022/2025, Windows 10/11 à jour). CNDS **prépare l'annuaire** ; la rotation et l'écriture du mot de passe sont faites par le client Windows (piloté par GPO), et la lecture par l'outil Windows natif (`Get-LapsADPassword`). **L'opérateur ne lit ni ne stocke jamais le mot de passe.**

## Activer le support LAPS

LAPS s'active sur le `SambaDomain`. L'opérateur étend alors le schéma AD avec les attributs `msLAPS-*` et autorise chaque machine à écrire ses propres attributs (l'équivalent de `Set-LapsADComputerSelfPermission`).

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaDomain
metadata:
  name: corp
  namespace: ad
spec:
  # …
  directory:
    laps:
      schemaExtension: true
```

:::caution[Irréversible — sauvegardez d'abord]
Une extension de schéma Active Directory **ne se supprime pas**. Faites un [`SambaDomainBackup`](/fr/reference/backup/) avant d'activer, et une fois à `true` laissez-le à `true` (retirer le bloc `laps` arrête seulement la réconciliation, le schéma reste). L'extension est appliquée **une fois**, par le DC émulateur PDC (maître de schéma), de façon idempotente.
:::

L'opérateur **recharge le schéma du DC à chaud** (`schemaUpdateNow` via le socket privilégié local) : les attributs sont servis **immédiatement**, sans redémarrage. Ils sont marqués **confidentiels** : non lisibles sans droit explicite.

## Politique client (GPO)

Le client Windows LAPS se pilote par stratégie, sous la clé `HKLM\Software\Microsoft\Policies\LAPS`. Poussez-la par GPO avec un [`SambaGroupPolicy`](/fr/reference/grouppolicy/) lié à l'OU des postes :

| Valeur | Réglage | Sens |
| --- | --- | --- |
| `BackupDirectory` | `2` | Sauvegarder dans Active Directory. |
| `ADPasswordEncryptionEnabled` | `0` | **Mode clair** (voir la limite ci-dessous). |
| `PasswordLength` | p. ex. `20` | Longueur du mot de passe généré. |
| `PasswordAgeDays` | p. ex. `30` | Période de rotation. |
| `PasswordComplexity` | `4` | Majuscules + minuscules + chiffres + spéciaux. |
| `AdministratorAccountName` | *(vide)* | Compte géré ; vide = l'administrateur local intégré. |

<details>
<summary>Exemple complet : ConfigMap + SambaGroupPolicy</summary>

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: laps-policy
  namespace: ad
data:
  policy.json: |
    [
      {"keyname":"Software\\Microsoft\\Policies\\LAPS","valuename":"BackupDirectory","class":"MACHINE","type":"REG_DWORD","data":2},
      {"keyname":"Software\\Microsoft\\Policies\\LAPS","valuename":"ADPasswordEncryptionEnabled","class":"MACHINE","type":"REG_DWORD","data":0},
      {"keyname":"Software\\Microsoft\\Policies\\LAPS","valuename":"PasswordLength","class":"MACHINE","type":"REG_DWORD","data":20},
      {"keyname":"Software\\Microsoft\\Policies\\LAPS","valuename":"PasswordAgeDays","class":"MACHINE","type":"REG_DWORD","data":30},
      {"keyname":"Software\\Microsoft\\Policies\\LAPS","valuename":"PasswordComplexity","class":"MACHINE","type":"REG_DWORD","data":4}
    ]
---
apiVersion: cnds.dev/v1alpha1
kind: SambaGroupPolicy
metadata:
  name: laps
  namespace: ad
spec:
  domainRef:
    name: corp
  displayName: LAPS
  registry:
    configMapRef:
      name: laps-policy
  links:
    - ouRef:
        name: postes        # l'OU où vivent les postes
```

</details>

Les postes doivent vivre dans une **OU** à laquelle lier la GPO : la boîte `CN=Computers` intégrée n'accepte pas de GPO. Utilisez [`spec.directory.defaultComputerOURef`](/fr/reference/sambadomain/) pour que les machines jointes atterrissent dans une OU liable.

Les postes déjà joints appliquent la politique au prochain cycle, ou immédiatement avec `Invoke-LapsPolicyProcessing`.

## Lire le mot de passe

Un administrateur autorisé lit le mot de passe courant depuis l'annuaire avec l'outil Windows natif :

```powershell
Get-LapsADPassword -Identity POSTE01 -AsPlainText
```

Les **Domain Admins** peuvent lire par défaut. Pour déléguer la lecture à un autre groupe (sans en faire des admins du domaine), utilisez `Set-LapsADReadPasswordPermission -Identity <OU> -AllowedPrincipals <groupe>`.

## Limite : mode chiffré (DPAPI-NG)

Windows LAPS sait chiffrer le mot de passe pour un groupe autorisé (DPAPI-NG, `ADPasswordEncryptionEnabled=1`). Ce mode s'appuie sur le service de distribution de clés de groupe (**GKDI/KDS**) servi par le DC. Samba ne sert pas (encore) ces clés aux clients pour DPAPI-NG : le poste échoue au chiffrement (`0x80090034`). CNDS utilise donc le **mode clair avec attribut confidentiel + ACL**, qui offre une confidentialité équivalente côté annuaire (l'attribut n'est lisible que par les principaux autorisés). Le mode chiffré sera activable quand Samba servira GKDI.

## Champs de `spec.directory.laps`

| Champ | Défaut | Description |
| --- | --- | --- |
| `schemaExtension` | — | Étend le schéma AD avec les attributs Windows LAPS `msLAPS-*` et le droit étendu de déchiffrement, puis autorise les machines à écrire leurs propres attributs. **Irréversible** ; ne peut pas repasser à `false` une fois `true`. |
