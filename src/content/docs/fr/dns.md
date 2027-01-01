---
title: "DNS du domaine"
---

Cette page traite du DNS côté clients : quel serveur DNS donner aux postes, et les redirecteurs. Pour ajouter un enregistrement dans la zone AD, utilisez l'objet [`SambaDNSRecord`](/fr/reference/dnsrecord/).

## Vue d'ensemble

La zone AD (`corp.example.org` pour un realm `CORP.EXAMPLE.ORG`) est servie par le DNS interne de Samba. Ses enregistrements vivent dans l'annuaire et se répliquent avec lui. Les postes et serveurs qui joignent le domaine y enregistrent eux-mêmes leur nom, par mise à jour dynamique sécurisée (GSS-TSIG).

L'opérateur ne modifie jamais le DNS du cluster. Comme dans un AD classique, **les clients utilisent l'IP du DC comme serveur DNS**. Le DC répond pour la zone AD et relaie le reste vers `spec.dns.forwarders`.

| Client | Serveur DNS à configurer |
| --- | --- |
| Poste ou serveur hors cluster | IP LoadBalancer du DC, lue dans `status.domainControllers[].address` |
| Pod du cluster membre du domaine | `dnsPolicy: None` et `dnsConfig.nameservers` copié depuis `status.dns.nameservers` |

Choisir un realm sous-domaine d'un domaine que vous contrôlez (`corp.example.org`), jamais un TLD inventé.

## Fixer l'IP du DC

L'adresse enregistrée dans la zone AD est celle du Service du DC. Elle doit rester stable, puisque les postes la portent en DNS. Fixez-la avec les annotations de votre implémentation de LoadBalancer. L'opérateur les recopie telles quelles et n'en interprète aucune.

La création du pool d'adresses et de l'annonce (L2, BGP) reste à votre charge.

```yaml
spec:
  network:
    dcAddressing: LoadBalancer
    dcService:
      # loadBalancerClass: io.cilium/l2-announcer   # facultatif
      annotations: {}          # appliquées au Service de chaque DC
    dcServiceOverrides:        # par DC, prioritaires sur dcService
      - ordinal: 0
        annotations:
          lbipam.cilium.io/ips: 192.168.0.210
```

Annotations usuelles :

| Implémentation | Annotation pour une IP fixe | Choix du pool |
| --- | --- | --- |
| Cilium LB IPAM | `lbipam.cilium.io/ips: <ip>` | sélecteur du `CiliumLoadBalancerIPPool` sur les labels du Service (`dcService.labels`) |
| MetalLB ≥ 0.14 | `metallb.io/loadBalancerIPs: <ip>` | `metallb.io/address-pool: <pool>` |
| MetalLB < 0.14 | `metallb.universe.tf/loadBalancerIPs: <ip>` | `metallb.universe.tf/address-pool: <pool>` |
| kube-vip | `kube-vip.io/loadbalancerIPs: <ip>` | — |

Si l'IP change malgré tout (Service recréé sans annotation), l'opérateur met à jour les enregistrements A du DC. Les postes, eux, gardent l'ancienne IP en DNS.

## Option : renvoi depuis le CoreDNS de votre cluster

Si vous voulez que tous les pods résolvent la zone AD sans `dnsConfig`, ajoutez vous-même un renvoi conditionnel dans le CoreDNS du cluster. L'opérateur ne le fait pas. Le bloc à jour est publié dans `status.dns.coreDNSStub` :

```
kubectl get sambadomain corp -o jsonpath='{.status.dns.coreDNSStub}'
```

```
corp.example.org:53 {
    errors
    cache 30
    forward . 192.168.0.210
}
```

Où l'ajouter selon la distribution :

- **RKE2** : `HelmChartConfig` du chart `rke2-coredns`, valeur `servers` (ajouter un serveur pour la zone).
- **k3s** : ConfigMap `coredns-custom` dans `kube-system`, clé `<nom>.server`.
- **CoreDNS « vanilla »** : ConfigMap `coredns` de `kube-system`, bloc ajouté au `Corefile`.

Ce bloc est un **renvoi**, pas une copie de la zone : les mises à jour dynamiques des postes vont toujours au DC.

## Option : DNS externe (external-dns, k8s_gateway)

Les labels et annotations de `dcService` permettent de publier le nom d'hôte des DC dans un DNS externe. Cela ne délègue pas la zone AD elle-même. La délégation (NS + glue dans la zone parente) n'est possible qu'avec un fournisseur qui gère les NS. Le plugin `etcd` de CoreDNS, le provider `coredns` d'external-dns et k8s_gateway ne le permettent pas. À défaut, utilisez un renvoi conditionnel dans le résolveur de vos postes, ou pointez-les directement sur le DC.
