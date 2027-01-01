---
title: "Journaux Windows → SIEM (OpenWEC)"
---

Collecter les journaux d'événements des **membres Windows** du domaine (postes, serveurs) vers un SIEM, **sans agent tiers** sur les machines, via **Windows Event Forwarding (WEF)** et le collecteur open-source [**OpenWEC**](https://github.com/cea-sec/openwec) (CEA, Rust, GPL-3.0).

CNDS ne déploie pas OpenWEC. Il fournit la glue Active Directory que WEF exige — un compte de service Kerberos ([`SambaServiceAccount`](/fr/reference/serviceaccount/)), un enregistrement DNS ([`SambaDNSRecord`](/fr/reference/dnsrecord/)) et la GPO côté clients ([`SambaGroupPolicy`](/fr/reference/grouppolicy/)). OpenWEC, vous le déployez à côté.

## Architecture

![Flux WEF : membre Windows → Service LoadBalancer :5985 → openwecd (collecteur) → SIEM ; activé par SambaServiceAccount (SPN+keytab) et SambaDNSRecord.](/assets/observability-siem-flow.svg)

Le client Windows **pousse** ses events (mode *source-initiated*) vers le collecteur, en s'authentifiant en **Kerberos** sur le SPN `http/<collecteur>`. Le collecteur valide avec le **keytab** du compte de service et écrit les events vers la sortie configurée (ici un fichier, pour un vrai SIEM : Kafka/TCP/Redis en JSON).

Les valeurs à remplacer dans les manifestes qui suivent sont marquées `<…>`.

## Prérequis

- Un domaine `SambaDomain` **Managed** (les CR d'annuaire/GPO ne s'appliquent qu'en Managed).
- Un pool d'IP LoadBalancer (MetalLB…) routable depuis les membres Windows.
- Egress cluster vers `ghcr.io` (image OpenWEC).

## 1. Compte de service Kerberos (`SambaServiceAccount`)

WEF s'authentifie sur le **SPN du collecteur**. Le client WinRM demande `host/<collecteur>` **depuis Windows Server 2025** (et `http/<collecteur>` sur les versions antérieures) — CNDS enregistre les **deux** SPN sur le compte et les exporte dans le keytab. Côté OpenWEC, alignez `service_principal_name` sur le SPN que vos clients demandent : `host/<collecteur>` pour un parc Server 2025+, `http/<collecteur>` sinon, ou **deux `[[collectors]]`** (un par SPN, chacun sur une `(adresse, port)` distincte) pour un parc mixte 2022+2025. Un SPN mal aligné fait échouer l'authentification côté collecteur (message trompeur « Kerberos flags not compliant »). CNDS ne fournit **aucun forwarder** (c'est le forwarder WEF natif de Windows qui pousse) : l'intégration est purement **GPO**. Un parc mixte implique donc **deux collecteurs → deux URL** → **deux `SambaGroupPolicy` WEF** (une par URL), chacune **ciblée sur l'OS correspondant** (OU dédiée, ou filtre WMI sur la version) — un seul collecteur n'accepte pas les deux SPN. *(Un GPO unique à valeur `SubscriptionManager` conditionnelle par OS passerait par des Group Policy Preferences + Item-Level Targeting — appliquées **côté client** Windows, Samba ne faisant que stocker le SYSVOL. `SambaGroupPolicy` **ingère** aujourd'hui du `Registry.pol`, pas les Preferences GPP ; d'où deux GPO en attendant qu'il sache ingérer ce format.)*

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaServiceAccount
metadata:
  name: wec
  namespace: <NAMESPACE>
spec:
  domainRef:  # ex. corp
    name: <DOMAIN>
  sAMAccountName: svc-wec
  secretName: wec-bind
  keytabSecretName: wec-keytab           # Secret produit, clé krb5.keytab
  servicePrincipalNames:
    - http/<COLLECTOR_FQDN>              # ex. wec.corp.example.org
    - host/<COLLECTOR_FQDN>
```

## 2. Service LoadBalancer + DNS

```yaml
apiVersion: v1
kind: Service
metadata:
  name: openwec
  namespace: <NAMESPACE>
  labels:
    app: openwec
spec:
  type: LoadBalancer
  selector:
    app: openwec
  ports: [{name: wef, port: 5985, targetPort: 5985, protocol: TCP}]
```

Relevez l'IP attribuée (`kubectl get svc openwec -n <NAMESPACE>`), puis publiez le DNS :

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaDNSRecord
metadata:
  name: wec
  namespace: <NAMESPACE>
spec:
  domainRef:
    name: <DOMAIN>
  name: wec                              # → <COLLECTOR_FQDN>
  type: A
  data: ["<LB_IP>"]                      # l'IP du Service LoadBalancer
```

## 3. OpenWEC (collecteur)

Config dans une ConfigMap :

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: openwec-conf
  namespace: <NAMESPACE>
data:
  openwec.conf.toml: |
    [server]
    keytab = "/etc/openwec.keytab"
    [database]
    type = "SQLite"
    path = "/var/lib/openwec/db/openwec.sqlite"
    [[collectors]]
    hostname = "<COLLECTOR_FQDN>"
    listen_address = "0.0.0.0"
    [collectors.authentication]
    type = "Kerberos"
    service_principal_name = "http/<COLLECTOR_FQDN>@<REALM>"   # REALM en MAJUSCULES
```

Une **subscription** (fichier chargé au démarrage depuis `/etc/openwec.d/` — la méthode recommandée ; le CLI `openwec subscriptions` est déprécié) :

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: openwec-subs
  namespace: <NAMESPACE>
data:
  security.toml: |
    uuid = "<UUID>"                      # générer: uuidgen
    name = "security"
    query = """
    <QueryList>
      <Query Id="0">
        <Select Path="Security">*</Select>
        <Select Path="System">*</Select>
        <Select Path="Application">*</Select>
      </Query>
    </QueryList>
    """
    [options]
    enabled = true
    uri = "/subscription"                # doit matcher l'URI de la GPO (§5)
    [[outputs]]
    driver = "Files"                     # pour un vrai SIEM: Kafka / Tcp / Redis
    format = "Json"                      # Raw aussi dispo
    config = { path = "/var/lib/openwec/data/messages" }
```

Déploiement (une seule replica — SQLite = un seul writer ; `fsGroup: 1000` = l'uid/gid de l'utilisateur `openwec`, **obligatoire** sinon la DB ne s'ouvre pas) :

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: openwec
  namespace: <NAMESPACE>
  labels:
    app: openwec
spec:
  replicas: 1
  selector:
    matchLabels:
      app: openwec
  template:
    metadata:
      labels:
        app: openwec
    spec:
      securityContext:  # cf. Troubleshooting
        fsGroup: 1000
      containers:
        - name: openwecd
          image: ghcr.io/cea-sec/openwec:latest  # épingler par digest en prod
          ports: [{containerPort: 5985}]
          volumeMounts:
            - name: conf
              mountPath: /etc/openwec.conf.toml
              subPath: openwec.conf.toml
              readOnly: true
            - name: subs
              mountPath: /etc/openwec.d/
              readOnly: true
            - name: keytab
              mountPath: /etc/openwec.keytab
              subPath: krb5.keytab
              readOnly: true
            - name: db
              mountPath: /var/lib/openwec/db
            - name: data
              mountPath: /var/lib/openwec/data
      volumes:
        - name: conf
          configMap:
            name: openwec-conf
        - name: subs
          configMap:
            name: openwec-subs
        - name: keytab
          secret:
            secretName: wec-keytab
        - name: db
          persistentVolumeClaim:
            claimName: openwec-db
        - name: data
          persistentVolumeClaim:
            claimName: openwec-data
```

(+ deux PVC `openwec-db` et `openwec-data`, `ReadWriteOnce`.)

## 4. Configurer les clients Windows — `SambaGroupPolicy`

C'est ici que CNDS fait le travail côté domaine : une GPO liée à la racine (ou à une OU) qui configure **tous les membres Windows** pour forwarder vers le collecteur. La ConfigMap porte les entrées registre, la `SambaGroupPolicy` la pousse en SYSVOL.

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: wef-gpo
  namespace: <NAMESPACE>
data:
  policy.json: |
    [
      {
        "class": "MACHINE",
        "keyname": "Software\\Policies\\Microsoft\\Windows\\EventLog\\EventForwarding\\SubscriptionManager",
        "valuename": "1", "type": "REG_SZ",
        "data": "Server=http://<COLLECTOR_FQDN>:5985/<URI>,Refresh=3600"
      },
      {
        "class": "MACHINE",
        "keyname": "System\\CurrentControlSet\\Services\\WinRM",
        "valuename": "Start", "type": "REG_DWORD", "data": 2
      }
    ]
---
apiVersion: cnds.dev/v1alpha1
kind: SambaGroupPolicy
metadata:
  name: wef
  namespace: <NAMESPACE>
spec:
  domainRef:
    name: <DOMAIN>
  displayName: "Windows Event Forwarding → OpenWEC"
  links:
    - domainRoot: true                 # tous les membres ; ou ciblez une OU
  registry:
    configMapRef:
      name: wef-gpo
    key: policy.json
```

Points à adapter :

- `<URI>` dans l'URL `Server=…/<URI>` **doit être identique** à `uri` de la subscription (§3). Ex. `/subscription`.
- `Refresh=3600` : intervalle (s) où le client ré-énumère les subscriptions. Mettez `30` pour tester, `3600` en prod.
- `WinRM\Start=2` (Automatic) garantit que le service WinRM démarre. Il faut un **redémarrage** (ou un `gpupdate /force` + start du service) pour l'appliquer.
- **Canal `Security`** : le forwarder (Network Service) doit être membre du groupe **Event Log Readers** pour le lire. À défaut, utilisez `System`/`Application`. (Restreindre à ces canaux sinon.) C'est une adhésion de groupe, à gérer à part (GPO Restricted Groups ou manuellement).

## 5. Vérifier

Sur un membre Windows : `gpupdate /force` puis redémarrage (ou démarrage de WinRM). Générez un event :

```powershell
eventcreate /t information /id 777 /l application /so WECTEST /d "test openwec"
```

Côté collecteur, l'event doit apparaître dans la sortie :

```bash
kubectl exec deploy/openwec -n <NAMESPACE> -- sh -c "tail /var/lib/openwec/data/messages"
# → <Event …><Provider Name='WECTEST'/><EventID>777</EventID>…<Computer><FQDN du client></Computer>…
```

## Sorties vers SIEM

Le driver `Files` sert pour les tests. Pour un vrai SIEM, utilisez un driver de flux dans `[[outputs]]` de la subscription : **Kafka**, **Tcp** (TLS + cert client possibles), **Redis** (LPUSH), **UnixDatagram** ; format **Json**. ⚠️ OpenWEC ne garantit pas l'exactly-once (un event peut être écrit plusieurs fois) → prévoir la déduplication en aval.

## Dépannage

Symptômes courants et leur résolution :

| Symptôme | Cause | Résolution |
| --- | --- | --- |
| Pod openwecd en CrashLoop, `db init` → `unable to open database file` (SQLite code 14) | PVC montée en `root:root`, le process tourne en user `openwec` (uid/gid **1000**) | `securityContext.fsGroup: 1000` sur le pod → le kubelet chowne les volumes |
| `WARN server::subscription - There are no active subscriptions!` en boucle alors que la subscription existe et est `enabled` | openwecd lit les subscriptions **au démarrage** seulement (pas de reload live) | Après un chargement de subscription, **`kubectl rollout restart deploy/openwec`** |
| `openwec subscriptions load` → `UNIQUE constraint failed: subscriptions.name` | Un chargement avec un **nouveau uuid** mais le **même `name`** qu'une subscription existante | Utiliser le **même uuid** (mise à jour), ou `subscriptions delete <name>` d'abord. Mieux : gérer les subscriptions par **fichiers dans `/etc/openwec.d/`** (ConfigMap), le CLI est déprécié |
| `openwec subscriptions load` reste bloqué puis `Aborted` | Le CLI demande une confirmation interactive (pas de TTY dans `kubectl exec`) | `-k/--keep`, ou `echo Y \| kubectl exec -i …` |
| Le client Windows ne forwarde rien, pas de requête côté collecteur | WinRM pas démarré, ou la GPO pas appliquée | WinRM en Automatic + démarré, `gpupdate /force` + reboot, vérifier `Resolve-DnsName <COLLECTOR_FQDN>` et `Test-NetConnection <COLLECTOR_FQDN> -Port 5985` |
| Events `System`/`Application` OK mais **`Security` absent** | Le forwarder (Network Service) n'a pas le droit de lire le canal Security | Ajouter Network Service au groupe **Event Log Readers** (Restricted Groups ou manuel) |
| Authentification refusée (401 / Kerberos) | SPN `http/<collecteur>` non enregistré, DNS absent, keytab absent/mauvais realm | Vérifier le `SambaServiceAccount` (SPNs + keytab), le `SambaDNSRecord`, et `service_principal_name` = `http/<COLLECTOR_FQDN>@<REALM>` (realm en MAJUSCULES) |
