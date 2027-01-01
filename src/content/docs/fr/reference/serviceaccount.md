---
title: "SambaServiceAccount (compte de service + Secret de connexion)"
---

`SambaServiceAccount` provisionne un **compte d'annuaire en lecture seule** et un **Secret de connexion** prêt à consommer par un service externe : un **IdP** qui fédère sur le domaine (Keycloak, Authentik…), un serveur **RADIUS**, ou toute application qui fait un *bind* LDAP. C'est la primitive sur laquelle repose la fédération d'identité : Samba AD reste la source d'identité, un IdP moderne reste l'émetteur de jetons.

C'est une fine couche au-dessus de [`SambaUser`](/fr/reference/directory/) : l'agent in-DC fait toutes les écritures d'annuaire et l'opérateur ne lit aucun Secret.

## Exemple

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaServiceAccount
metadata:
  name: keycloak-ldap
  namespace: ad
spec:
  domainRef:
    name: corp
  sAMAccountName: svc-keycloak        # compte de bind RO (immuable)
  # ouRef: {name: services}          # optionnel : OU où créer le compte (sinon l'OU racine)
  secretName: keycloak-ldap-federation
  # ldapURL: ldaps://dc.corp.example.org:636   # optionnel : sinon ldaps://<realm>:636
  # SSO Kerberos (optionnel) : le compte porte le SPN de l'IdP + un keytab exporté dans un Secret séparé
  # servicePrincipalNames: [HTTP/sso.corp.example.org]
  # keytabSecretName: keycloak-sso-keytab        # clé "krb5.keytab", distinct du Secret de connexion
```

Pour du SSO Kerberos/SPNEGO côté IdP (le navigateur présente un ticket, l'IdP le valide), renseignez `servicePrincipalNames` (le SPN de l'IdP, ex. `HTTP/sso…`) et `keytabSecretName` : l'opérateur pose le SPN sur le compte et l'agent in-DC exporte le keytab (clé `krb5.keytab`) dans ce Secret, distinct du Secret de connexion car l'agent l'écrit en delete+create. L'IdP consomme alors les deux : la fédération LDAP (Secret de connexion) et le keytab Kerberos.

## Le Secret de connexion

L'opérateur écrit `spec.secretName` une seule fois (mot de passe généré, stable) et ne le relit jamais ; il sert aussi de source de mot de passe au compte (le `SambaUser` managé pointe dessus).

| Clé | Contenu |
|---|---|
| `url` | URL LDAP(S) du domaine (`ldaps://<realm>:636` par défaut) |
| `bindUser` | UPN de bind, `<compte>@<realm minuscule>` |
| `bindDN` | DN de bind, `CN=<compte>,OU=<rootOU, défaut cnds>,<baseDN>` (les comptes CNDS vivent sous l'OU racine, pas `CN=Users`) |
| `bindPassword` | mot de passe généré |
| `baseDN` | base de recherche, `DC=…` dérivé du realm |
| `realm` | realm Kerberos (majuscules) |

Côté IdP : LDAP user federation pointée sur `url` et `baseDN`, *bind* avec `bindUser`/`bindDN` et `bindPassword`. La CA pour LDAPS se référence séparément (CA déjà publiée, [`SambaTrustedCA`](/fr/reference/trustedca/) ou endpoint PKI).

## Sécurité

- Compte en **lecture seule** (aucun groupe privilégié) ; le Secret contient un mot de passe de *bind* — même périmètre de risque qu'un compte de service AD classique, jamais de droit d'écriture.
- L'opérateur **crée** le Secret (droit `create`) et ne le **lit** jamais ; l'agent in-DC applique le mot de passe.
- `deletionPolicy: Orphan` conserve le compte AD si le CR est supprimé (défaut `Delete`).

## Statut

| Champ | Description |
|---|---|
| `dn` | DN du compte créé dans l'annuaire. |
| `objectGUID` | GUID du compte (identité stable, indépendante du nom). |
| `secretRef` | Nom du Secret de connexion écrit. |
| `conditions` | `Ready` quand le compte et le ou les Secrets sont provisionnés. |

## Rendre la sortie pour un consommateur

Pour rendre cette sortie dans le format attendu par Crossplane (CR `UserFederation` Keycloak) ou un script (Secret générique de facts), sans que l'opérateur applique ni touche l'IdP, utilisez [`SambaFederation`](/fr/reference/federation/), qui consomme ce `SambaServiceAccount`.
