---
title: "Démarrage rapide"
---

Ce guide déploie un domaine Active Directory à un contrôleur, vérifie qu'il authentifie en Kerberos, puis y rattache un poste. Comptez une dizaine de minutes.

## Objectifs

- Installer l'opérateur CNDS.
- Provisionner un domaine `CORP.EXAMPLE.ORG` servi par un contrôleur.
- Obtenir un ticket Kerberos et lister un partage, pour confirmer que le domaine répond.

## Prérequis

- Un cluster Kubernetes ≥ 1.30 et `kubectl` configuré.
- [cert-manager](https://cert-manager.io/docs/installation/) installé : le contrôleur sert LDAPS avec un certificat qu'il émet.
- Un LoadBalancer (Cilium, MetalLB, kube-vip…) et son pool d'adresses, pour donner au contrôleur une IP stable.
- Les images CNDS accessibles depuis le cluster — elles sont publiques sur `ghcr.io/cloudnative-ds/cnds/*` (voir l'[installation](/fr/install/)).

## 1. Installer l'opérateur

Le contrôleur de domaine tourne en root dans son conteneur (avec un petit jeu explicite de
capabilities Linux — voir le [modèle de sécurité](/fr/security/)), son namespace doit donc
l'admettre au titre du Pod Security Admission. Créez le namespace du domaine et labellisez-le
`privileged` :

```bash
kubectl create namespace ad
kubectl label namespace ad pod-security.kubernetes.io/enforce=privileged
```

Installez le chart Helm signé depuis GHCR et attendez que l'opérateur soit prêt :

```bash
helm install cnds oci://ghcr.io/cloudnative-ds/cnds/cnds --version 0.1.0 \
  -n cnds-system --create-namespace \
  --set watchNamespaces='{ad}'

kubectl -n cnds-system rollout status deploy/cnds-controller-manager
```

```
deployment "cnds-controller-manager" successfully rolled out
```

L'opérateur n'agit que dans les namespaces de `watchNamespaces` — ici `ad`. L'[installation](/fr/install/) détaille toutes les valeurs du chart.

## 2. Créer un émetteur de certificats

Le contrôleur a besoin d'un `Issuer` (ou `ClusterIssuer`) cert-manager pour son certificat LDAPS. N'importe lequel convient ; cet exemple crée une CA interne au namespace :

```yaml
apiVersion: cert-manager.io/v1
kind: Issuer
metadata:
  name: selfsigned
  namespace: ad
spec:
  selfSigned: {}
---
apiVersion: cert-manager.io/v1
kind: Certificate
metadata:
  name: corp-ca
  namespace: ad
spec:
  isCA: true
  commonName: Corp CA
  secretName: corp-ca
  privateKey:
    algorithm: ECDSA
    size: 256
  issuerRef:
    name: selfsigned
    kind: Issuer
---
apiVersion: cert-manager.io/v1
kind: Issuer
metadata:
  name: corp-ca
  namespace: ad
spec:
  ca:
    secretName: corp-ca
```

## 3. Créer le domaine

Déclarez le domaine. Le `realm` est son nom DNS ; l'annotation du Service fixe l'IP du contrôleur — adaptez-la à votre LoadBalancer (ici Cilium), comme détaillé dans [DNS du domaine](/fr/dns/).

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaDomain
metadata:
  name: corp
  namespace: ad
spec:
  realm: CORP.EXAMPLE.ORG
  netbiosName: CORP
  tls:
    issuerRef:
      name: corp-ca
      kind: Issuer
  network:
    dcServiceOverrides:
      - ordinal: 0
        annotations:
          lbipam.cilium.io/ips: 192.168.0.210
```

Appliquez-le et attendez qu'il soit prêt :

```bash
kubectl -n ad apply -f corp.yaml
kubectl -n ad wait sambadomain/corp --for=condition=Ready --timeout=5m
kubectl -n ad get sambadomain corp
```

```
NAME   REALM            READY   ADDRESS         AGE
corp   CORP.EXAMPLE.ORG   True    192.168.0.210   2m
```

`READY` passe à `True` quand le contrôleur sert le domaine — comptez quelques minutes au premier démarrage, le temps de la provision. L'opérateur a généré le mot de passe du compte `Administrator` dans le Secret `corp-admin` :

```bash
kubectl -n ad get secret corp-admin -o jsonpath='{.data.password}' | base64 -d
```

## 4. Vérifier le domaine

Depuis une machine qui utilise le contrôleur comme serveur DNS, demandez un ticket Kerberos et listez un partage. Déclarez d'abord l'adresse du contrôleur (`192.168.0.210`) comme serveur DNS de la machine : il résout la zone AD et relaie le reste.

```bash
dig +short _ldap._tcp.corp.example.org SRV
kinit Administrator@CORP.EXAMPLE.ORG
smbclient -L dc-0.corp.example.org --use-kerberos=required
```

```
0 100 389 dc-0.corp.example.org.
```

`dig` renvoie l'enregistrement de service du contrôleur, `kinit` accorde un ticket sans erreur, et `smbclient` affiche la liste des partages : l'authentification Kerberos fonctionne.

## 5. Rejoindre des postes

- **Windows** — voir [Rejoindre un poste Windows](/fr/join-windows/). Le poste utilise le contrôleur comme serveur DNS, puis enregistre lui-même son nom dans la zone du domaine.
- **Linux** — voir [Rejoindre un poste Linux](/fr/join-linux/). `realm join` (realmd/SSSD) en Kerberos ; SSSD fournit ensuite comptes et groupes AD à NSS/PAM (SSH, `sudo`, `id`).

## Et ensuite

Ce domaine démarre en mode `Detached` (le défaut) : l'opérateur gère le contrôleur mais n'écrit pas dans l'annuaire. Pour déclarer utilisateurs, groupes, OU et DNS en ressources Kubernetes, **créez le domaine avec `management: Managed`**. Le passage `Detached → Managed` n'est pas autorisé : seul `Managed → Detached` l'est (on peut verrouiller un domaine une fois prêt, jamais accorder en silence les droits d'écriture annuaire à un domaine déjà en service).

- [Modes de gestion](/fr/modes-de-gestion/) — ce que permettent `Detached` et `Managed`.
- [Objets d'annuaire](/fr/reference/directory/) — utilisateurs, groupes, OU, DNS.
- [DNS du domaine](/fr/dns/) — fixer l'IP, renvoyer depuis CoreDNS, exposer un DNS externe.
- [Cycle de vie & mises à niveau](/fr/lifecycle/) — plusieurs contrôleurs, montées de version, teardown.
- [Modèle de sécurité](/fr/security/) — pouvoirs de l'opérateur, profil durci, mot de passe admin.
