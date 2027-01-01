---
title: "SambaRadius (RADIUS / EAP-TLS)"
---

`SambaRadius` déploie un serveur **FreeRADIUS** pour l'authentification réseau (802.1X / VPN) en **EAP-TLS** : les clients présentent un certificat émis par une CA de confiance. EAP-TLS ne requiert ni jointure de domaine, ni winbind, ni identifiants dans le pod, et n'utilise pas NTLM (compatible profil Hardened).

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaRadius
metadata:
  name: radius
  namespace: ad
spec:
  domainRef:
    name: corp
  tls:
    issuerRef:  # cert serveur (cert-manager / Vault / OpenBao)
      name: corp-ca
      kind: Issuer
  clientCASecretRef:  # CA validant les certs clients (clé ca.crt)
    name: client-ca
  clients:
    - name: switch-1
      subnet: 10.0.0.0/24
      secretRef:
        name: nas-switch-1
  serviceType: LoadBalancer                    # exposer aux NAS externes
```

## Champs

| Champ | Description |
| --- | --- |
| `domainRef` | Domaine de rattachement (contexte de realm). |
| `tls.issuerRef` | Issuer cert-manager qui signe le certificat serveur EAP. |
| `hibernation` | `true` met le Deployment à **zéro réplica** (Service et config gardés) ; retirer le champ le relance. Voir [Hibernation](/fr/lifecycle/#hibernation). |
| `clientCASecretRef` / `clientCAKey` | Secret portant la CA qui valide les certificats clients (clé `ca.crt` par défaut). Publiez cette même CA avec [`SambaTrustedCA`](/fr/reference/trustedca/) pour que l'annuaire lui fasse confiance. |
| `clients[]` | NAS autorisés : `name`, `subnet` (IP/CIDR), `secretRef` (secret partagé, clé `secret`). |
| `serviceType` | `ClusterIP` (défaut), `LoadBalancer` ou `NodePort`. |
| `methods[]` | Méthodes EAP activées. Défaut `[eap-tls]`. Valeurs : `eap-tls` (certificat, aucun join), `ttls-pap` (mot de passe validé par **Kerberos** dans le tunnel TLS — exige un join pour le keytab machine, compatible Hardened, sans NTLM), `peap-mschapv2` (mot de passe validé par **NTLM** — exige un join et lève `SecurityProfileWeakened` ; déconseillé, voir ci-dessous). |
| `join` | Identifiants de jointure (requis dès qu'une méthode par mot de passe est activée : le serveur a besoin d'un keytab machine) : `secretRef`, `usernameKey` (défaut `Administrator`), `passwordKey` (défaut `password`). |
| `scheduling` | Placement du pod RADIUS (optionnel) : `nodeSelector`, `affinity`, `tolerations`, `priorityClassName`. |

Les secrets partagés des NAS et les identifiants de join sont montés dans le pod, qui assemble sa configuration localement. L'opérateur ne les lit jamais.

### Exemple — mot de passe par Kerberos (EAP-TTLS/PAP)

```yaml
spec:
  domainRef:
    name: corp
  tls:
    issuerRef:
      name: corp-ca
      kind: Issuer
  methods: [eap-tls, ttls-pap]              # cert OU mot de passe
  join:
    secretRef:  # join one-shot → keytab machine
      name: radius-join
  clients:
    - name: wifi-ap
      subnet: 10.0.1.0/24
      secretRef:
        name: nas-wifi
  serviceType: LoadBalancer
```

## Statut

`endpoint` (adresse du service, port 1812/udp), `conditions` (`Ready`).

Les certificats clients sont émis par une CA externe (Vault/OpenBao via cert-manager), comme pour [PKINIT](/fr/reference/pkinit/) : la même CA sert au login par certificat et à EAP-TLS.

## Vérifier

L'image RADIUS embarque `eapol_test` (wpa_supplicant), qui rejoue l'échange EAP d'un authentificateur 802.1X. Écrivez une configuration cliente, puis lancez `eapol_test` contre l'adresse du service (`status.endpoint`) avec le secret partagé d'un client déclaré.

### EAP-TLS

Le client présente un certificat qui chaîne à la CA de `clientCASecretRef`, et valide le certificat serveur avec la CA du domaine :

```ini
network={
    key_mgmt=IEEE8021X
    eap=TLS
    identity="alice"
    ca_cert="/chemin/server-ca.pem"
    client_cert="/chemin/client.crt"
    private_key="/chemin/client.key"
}
```

```bash
eapol_test -c eap-tls.conf -a <endpoint> -p 1812 -s <secret-partagé>
```

La sortie se termine par `Access-Accept` puis `SUCCESS` : le serveur a accepté le certificat, sans jointure ni NTLM.

### EAP-TTLS/PAP

Le client envoie le mot de passe d'un utilisateur du domaine dans le tunnel TLS ; le serveur le valide par Kerberos.

```ini
network={
    key_mgmt=IEEE8021X
    eap=TTLS
    anonymous_identity="anon"
    identity="alice"
    password="…"
    phase2="auth=PAP"
    ca_cert="/chemin/server-ca.pem"
}
```

Un mot de passe valide donne `Access-Accept` ; un mot de passe erroné, `Access-Reject`.

## Durcissement

Le pod tourne non-root (utilisateur `radiusd`, uid 95), toutes les capabilities retirées, système de fichiers racine en lecture seule ; la configuration est recopiée dans un volume `emptyDir` (`/run`).

## PEAP-MSCHAPv2 — disponible mais déconseillé

`peap-mschapv2` existe dans `methods[]` pour les NAS et clients qui ne savent faire que ça, mais il valide le mot de passe par **NTLM** : l'activer lève la condition `SecurityProfileWeakened` sur le domaine. Préférez `ttls-pap` (mot de passe validé par Kerberos dans le tunnel TLS), qui couvre le même besoin d'authentification par mot de passe sans NTLM et sans affaiblir le durcissement.
