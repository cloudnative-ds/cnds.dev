---
title: "SambaUser"
---

`SambaUser` crée un **utilisateur** du domaine — une personne **ou** un compte de service. L'exemple ci-dessous est un compte de service (`svc-sql`, avec SPN et keytab) ; pour un **utilisateur humain**, ce sont les mêmes champs sans `servicePrincipalNames` ni `keytab`. Mode `Managed`.

## Exemple

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaUser
metadata:
  name: svc-sql
  namespace: ad
spec:
  domainRef:
    name: corp
  sAMAccountName: svc-sql
  ouRef:                 # facultatif
    name: services
  passwordSecretRef:
    name: svc-sql-pw
    key: password
  servicePrincipalNames: ["MSSQLSvc/sql.corp.example.org:1433"]
  displayName: Service SQL
  description: Compte de service
  mail: svc-sql@corp.example.org
  flags:
    passwordNeverExpires: true
  keytab:
    secretName: svc-sql-keytab
  deletionPolicy: Delete
```

## Champs de `spec`

| Champ | Défaut | Description |
| --- | --- | --- |
| `domainRef.name` | — | Le `SambaDomain` servi (même namespace). |
| `sAMAccountName` | — | Nom de connexion du compte. **Immuable.** |
| `ouRef.name` | OU racine | `SambaOrganizationalUnit` où placer le compte. Changer déplace le compte. |
| `passwordSecretRef` | — | `{name, key}` du Secret portant le mot de passe (voir [Mot de passe](#mot-de-passe)). |
| `servicePrincipalNames[]` | — | SPN du compte. Liste présente = **imposée** ; absente = non touchée. |
| `keytab.secretName` | — | Si présent, l'agent exporte un keytab Kerberos du compte (principal **et** SPN) vers ce Secret (clé `krb5.keytab`) — mécanisme qu'utilise [`SambaServiceAccount`](/fr/reference/serviceaccount/). |
| `flags` | — | Bits de compte gérés (voir [Drapeaux](#drapeaux)). |
| `delegation` | — | Délégation Kerberos contrainte / RBCD (voir [Délégation](#delegation)). |
| `displayName`, `description`, `mail` | — | Attributs rétablis s'ils sont déclarés. |
| `deletionPolicy` | `Delete` | `Delete` supprime le compte ; `Orphan` le laisse. |

Le compte est créé **actif** (`userAccountControl 512`), sous l'OU indiquée.

<a id="mot-de-passe"></a>

## Mot de passe

Le mot de passe est lu depuis `passwordSecretRef`, appliqué à la création puis **seulement quand la valeur du Secret change** (`pwdLastSet` ne bouge pas sur les boucles sans changement). Pour le changer ou le réinitialiser, mettez à jour la valeur du Secret : c'est le **seul** déclencheur, il n'y a pas de champ mot de passe en clair dans la ressource. Secret ou clé absents → `Ready=False`, raison `SecretNotFound`. La valeur n'apparaît jamais dans un journal, un Event ni un statut ; `status.passwordHash` est une empreinte HMAC non réversible hors du volume du DC.

<a id="drapeaux"></a>

## Drapeaux (`flags`)

Si le bloc est présent, les bits gérés sont imposés et les autres bits de `userAccountControl` conservés :

| Drapeau | Effet |
| --- | --- |
| `disabled` | Désactive le compte. |
| `passwordNeverExpires` | Le mot de passe n'expire jamais. |
| `smartcardRequired` | Exige une **ouverture de session par carte à puce** (`UF_SMARTCARD_REQUIRED`). Cohérent avec les templates PKINIT/smartcard de [`SambaCertEnrollment`](/fr/reference/cert-enrollment/) ; sous le profil Hardened (NTLM désactivé), rend le logon par certificat de fait obligatoire. |
| `mustChangePassword` | Force un **changement à la prochaine ouverture** (`pwdLastSet=0`). Appliqué quand l'opérateur (ré)écrit le mot de passe ; le changement propre de l'utilisateur ne le re-force jamais. Mutuellement exclusif avec `passwordNeverExpires`. |
| `accountExpires` | Instant d'**expiration du compte** (RFC3339), p. ex. `2027-06-01T00:00:00Z`. Absent = n'expire jamais. Pour les comptes prestataires/temporaires. |

<a id="delegation"></a>

## Délégation Kerberos (`delegation`)

Un compte de service peut être autorisé à **se faire passer pour un utilisateur** auprès d'un autre service (délégation Kerberos contrainte). Le bloc `delegation` impose exactement l'état déclaré ; l'agent l'applique via `samba-tool delegation`.

```yaml
spec:
  # …
  servicePrincipalNames:
    - http/web.corp.example.org
  delegation:
    allowedToDelegateTo:           # délégation contrainte (KCD, S4U2Proxy)
      - cifs/fs.corp.example.org
    protocolTransition: false      # true = S4U2Self (transition de protocole)
    allowedToActOnBehalfOf:        # délégation basée sur la ressource (RBCD)
      - app-backend$
```

| Champ | Attribut AD | Rôle |
| --- | --- | --- |
| `allowedToDelegateTo[]` | `msDS-AllowedToDelegateTo` | SPN des services auxquels ce compte peut déléguer (**contrainte / KCD**, S4U2Proxy). Liste gérée exactement. Kerberos uniquement sauf si `protocolTransition`. |
| `protocolTransition` | `UF_TRUSTED_TO_AUTHENTICATE_FOR_DELEGATION` | Autorise **S4U2Self** (transition de protocole). Sans lui, la délégation contrainte reste Kerberos seul. |
| `allowedToActOnBehalfOf[]` | `msDS-AllowedToActOnBehalfOfOtherIdentity` | Comptes (par `sAMAccountName`, `$` final pour une machine) autorisés à déléguer **vers** ce compte (**RBCD**) — configuré sur la ressource, sans privilège sur le front-end. |

La **délégation non contrainte** (`UF_TRUSTED_FOR_DELEGATION`) n'est **pas exposée** : c'est une invitation permanente à l'impersonation.

:::note[Vérifier]
Sur le DC : `samba-tool delegation show <compte>` montre les trois attributs (`UF_TRUSTED_FOR_DELEGATION` doit rester `False`).
:::

## `status`

| Champ | Description |
| --- | --- |
| `objectGUID` | GUID AD du compte — identité stable, jamais le nom. |
| `dn` | DN complet du compte. |
| `passwordHash` | Empreinte HMAC du mot de passe appliqué (jamais la valeur). |
| `conditions[]` | `Ready` et sa raison (`SecretNotFound`, `DomainDetached`…). |

Voir aussi les [règles communes](/fr/reference/directory/#règles-communes).
