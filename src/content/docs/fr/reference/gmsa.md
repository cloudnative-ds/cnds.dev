---
title: "SambaGMSA (comptes de service gérés)"
---

`SambaGMSA` déclare un **Group Managed Service Account** : une identité de service AD partagée dont le DC fait tourner le mot de passe automatiquement (dérivé de la clé racine KDS). Des principaux autorisés récupèrent le mot de passe courant en LDAP. Domaine **Managed**.

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaGMSA
metadata:
  name: websvc
  namespace: ad
spec:
  domainRef:
    name: corp
  dnsHostName: websvc.corp.example.org    # optionnel (défaut <name>.<zone>)
  allowedViewers: [k8s-linux-nodes, Administrator]   # qui peut récupérer le mot de passe
  passwordIntervalDays: 30
```

## Qui consomme un gMSA

- **Services et conteneurs Linux** : ils récupèrent le mot de passe tournant, en dérivent un **keytab** et s'authentifient en tant que ce compte partagé en Kerberos. Plusieurs pods partagent une identité AD sans secret statique, avec rotation automatique. (C'est le modèle supporté par Microsoft pour SQL Server sur Linux.)
- **Conteneurs Windows** : via le webhook officiel [`kubernetes-sigs/windows-gmsa`](https://github.com/kubernetes-sigs/windows-gmsa) et un host Windows (non géré par CNDS).

:::note[Les cmdlets RSAT ne valident pas contre Samba]
`Install-ADServiceAccount` / `Test-ADServiceAccount` (module PowerShell *ActiveDirectory*) s'appuient sur **ADWS** (Active Directory Web Services), que Samba **n'implémente pas** — elles échouent « no ADWS server ». Ce n'est pas un défaut du gMSA : il reste consommable par un service via le keytab Linux ou le webhook ci-dessus. Pour vérifier, récupérez le mot de passe en LDAP (ci-dessous), pas via ces cmdlets.
:::

## Champs

| Champ | Description |
| --- | --- |
| `domainRef` | Domaine Managed cible. |
| `dnsHostName` | Nom DNS/SPN du service (défaut `<name>.<zone>`). |
| `allowedViewers[]` | Principaux (sAMAccountName ou DN) autorisés à récupérer le mot de passe (`msDS-GroupMSAMembership`). |
| `passwordIntervalDays` | Intervalle de rotation (défaut 30). |
| `deletionPolicy` | `Delete` (défaut) supprime le compte ; `Orphan` le laisse. |

## Statut

`samAccountName` (`<name>$`), `dn`, `viewers`, `conditions` (`Ready`).

## Récupérer et utiliser (client Linux autorisé)

```
# en tant que principal autorisé, récupérer le mot de passe courant :
samba-tool user getpassword 'websvc$' --attributes=virtualClearTextUTF16
# ou exporter un keytab et s'authentifier comme le compte :
kinit -k -t websvc.keytab 'websvc$@CORP.EXAMPLE.ORG'
```

## Livraison automatique du keytab (`spec.keytab`)

Pour que des pods Linux consomment le gMSA sans rien câbler eux-mêmes, renseignez `spec.keytab` : l'opérateur déploie un **provider** dédié qui joint le domaine (son compte machine devient automatiquement un viewer autorisé), récupère le mot de passe tournant en LDAP/GSSAPI, dérive les clés Kerberos et écrit le **keytab dans un Secret**. Vos pods montent ce Secret (`krb5.keytab`) et font `kinit -k`.

```yaml
spec:
  domainRef:
    name: corp
  keytab:
    joinSecretRef:  # identifiants ponctuels de jointure (ex. Administrator)
      name: gmsa-join
    joinUsernameKey: username          # optionnel (défaut Administrator)
    joinPasswordKey: password          # optionnel (défaut password)
    secretName: websvc-keytab          # optionnel (défaut <name>-keytab)
    refreshInterval: 1h                # optionnel (défaut 1h)
    # scheduling: {nodeSelector, affinity, tolerations, priorityClassName, runtimeClassName}  # placement du provider
```

Le provider n'expose aucun identifiant d'opérateur : l'opérateur ne crée que le Secret (vide) et un Role limité à ce seul Secret pour le provider ; il ne lit jamais les Secrets. Un consommateur :

```yaml
volumes:
  - name: gmsa
    secret:
      secretName: websvc-keytab
# puis dans le conteneur :  kinit -k -t /mnt/gmsa/krb5.keytab 'websvc$@CORP.EXAMPLE.ORG'
```

Le keytab d'un gMSA est par nature un credential partagé (une identité pour N pods) : il vit dans un Secret, monté par les pods consommateurs.

### Sidecar manuel

Le binaire sous-jacent est `agent gmsa-keytab`, utilisable à la main en sidecar avec une identité viewer existante. Configuration par variables `CNDS_GMSA_{DN,REALM,DNSHOST,DC,ACCOUNT,KEYTAB|SECRET,REFRESH}`, identité viewer via `CNDS_GMSA_VIEWER_KT`/`CNDS_GMSA_VIEWER` (keytab machine) ou un ticket `KRB5CCNAME` existant.

L'agent crée le compte (`samba-tool service-account create`, local, sans identifiants), l'active (il est créé désactivé) et autorise les viewers. La clé racine KDS est créée au provisionnement du domaine, utilisable immédiatement. La dérivation mot de passe → keytab (parse du blob `msDS-ManagedPassword`, encodage AES `utf-16-le→utf-8`, sel forme ordinateur, string2key RFC 3962) produit un keytab utilisable directement (`kinit -k` → TGT).
