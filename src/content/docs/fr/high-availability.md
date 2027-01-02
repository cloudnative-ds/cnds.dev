---
title: "Haute disponibilité"
---

Un domaine CNDS survit à la perte du nœud d'un contrôleur si trois conditions sont réunies : **plusieurs contrôleurs**, un **stockage réseau** pour que leurs volumes migrent, et une **remédiation de nœud** qui débloque cette migration. À cela s'ajoute un point côté client : son **DNS ne doit pas être un point unique de défaillance**.

## Plusieurs contrôleurs

`spec.dcs[].count > 1` déploie plusieurs DC. L'opérateur répartit les [sept rôles FSMO](/fr/fsmo/), barre la mise `Ready` d'un DC tant que la réplication n'a pas convergé, et pose un `PodDisruptionBudget` (au plus un DC indisponible) pour que les *drains* et montées de version planifiés ne coupent jamais le domaine.

## DNS client sans SPOF — le Service DNS du domaine (automatique)

Un client Windows ou Linux qui n'a **qu'un seul DC comme serveur DNS** a ce DC pour **point unique de défaillance** : si ce DC tombe, la résolution DNS tombe avec lui, le client ne trouve **plus aucun** contrôleur (même si d'autres DC tournent) et l'authentification échoue (`ERROR_NO_LOGON_SERVERS`).

L'opérateur crée et maintient pour cela un Service **`<domaine>-dns`** : un **VIP unique** qui répartit le DNS (53 UDP+TCP) sur **tous les DC prêts**. Un DC qui tombe **sort automatiquement** des endpoints, le VIP continue de répondre via les autres.

![Les clients pointent un seul serveur DNS, le VIP du domaine, qui répartit sur tous les DC prêts ; un DC tombé sort automatiquement du VIP.](/assets/high-availability-dns.svg)

→ **Pointez le DNS de vos clients sur cette seule IP.** Pas besoin de lister tous les DC ni de reconfigurer les clients quand le jeu de DC change. Les Services par-DC gardent les adresses individuelles (ciblées par les enregistrements SRV, pour la découverte et la réplication AD).

:::note[ClusterIP par défaut, LoadBalancer en option]
Le Service DNS est un **ClusterIP par défaut** — directement utile aux consommateurs **internes** (pods, VM du cluster). Pour l'exposer aux clients **externes**, passez `spec.network.dnsService.type: LoadBalancer` et renseignez les **annotations** de votre LB (par ex. MetalLB `metallb.io/address-pool` ou `metallb.io/loadBalancerIPs`) dans `spec.network.dnsService.annotations`. Un Service LoadBalancer garde une ClusterIP, donc l'usage interne n'est jamais cassé.
:::

## NTP : la même logique

Le DC sert aussi l'heure du domaine (MS-SNTP signé, nécessaire à Kerberos). L'opérateur crée de la même façon un Service **`<domaine>-ntp`** (123/UDP) qui répartit le NTP sur **tous les DC prêts** — mêmes réglages que le DNS via `spec.network.ntpService` (**ClusterIP par défaut**, **LoadBalancer en option** avec annotations). NTP étant sans état et chaque DC sachant signer la réponse (clés machine répliquées), n'importe quel DC prêt répond. Un poste joint au domaine prend son heure via le domaine ; ce VIP sert surtout les clients **non joints** et donne une IP de temps unique, sans point unique de défaillance. Pointer un seul DC reste possible (le Service par-DC garde le 123).

## Stockage réseau pour la mobilité des contrôleurs

Un volume **`local-path` est lié à son nœud** : si le nœud meurt, le pod du DC **ne peut pas migrer** — ses données sont clouées sur le nœud mort. Il faut donc un **stockage réseau**, non lié au disque local du nœud (via `spec.storage.storageClassName`). Utilisez un **volume bloc réseau** — attaché au nœud puis formaté, le DC y voit un système de fichiers classique (**AWS EBS CSI**, **Ceph RBD**, **Longhorn**…) ; à la mort du nœud il se **détache et se rattache** ailleurs. Les données **ne sont alors pas clouées sur le nœud mort** : le pod se replanifie ailleurs **avec son volume**. Un DC écrit seul le sien, donc `ReadWriteOnce` suffit.

:::caution
N'adossez **pas** le volume d'un DC (ni d'un serveur de fichiers) à un **système de fichiers partagé ou distribué** — CephFS, NFS, toute classe `ReadWriteMany`. Les bases `sam.ldb` / TDB de Samba reposent sur des verrous `fcntl`/`mmap` que ces systèmes n'honorent pas de façon fiable, ce qui corrompt l'annuaire. **Bloc réseau** uniquement.
:::

## Reprise automatique sur perte de nœud — remédiation

Sur perte de nœud, Kubernetes **ne détache pas** les volumes et **n'évince pas** les pods tout seul : il attend la taint **`node.kubernetes.io/out-of-service`** (fonctionnalité *Non-graceful node shutdown*). Sans elle, le pod du DC reste bloqué et son volume réseau n'est jamais libéré.

Déployez donc un **opérateur de remédiation de nœud**, par exemple **[medik8s](https://www.medik8s.io/)** (NodeHealthCheck + Self-Node-Remediation) : il **détecte** le nœud défaillant, **pose la taint `out-of-service`**, **évince** les pods et **supprime les *volume attachments*** — après quoi un DC sur stockage réseau se replanifie et récupère tout seul.

:::note[Chart Helm medik8s]
medik8s est maintenu par Red Hat mais sans chart Helm officiel. Une chart Helm maintenue est disponible dans **[`naval-group/kubevirt-stack-charts`](https://github.com/naval-group/kubevirt-stack-charts)**.
:::

## En résumé

| Panne | Ce qui protège |
|---|---|
| Un DC indisponible (process, drain) | plusieurs DC + `PodDisruptionBudget` ; le client bascule via les SRV |
| **DNS client** (un seul DC-DNS) | le **Service DNS du domaine** (VIP multi-DC, automatique) |
| **NTP client** (une seule source de temps) | le **Service NTP du domaine** (VIP multi-DC, MS-SNTP signé) |
| **Perte du nœud d'un DC** | **stockage réseau** (volume mobile) **+ remédiation** (taint `out-of-service` via medik8s) |
