---
title: "SambaSite"
---

`SambaSite` déclare un **site Active Directory** et les **sous-réseaux** (CIDR) qui lui sont rattachés. L'AD associe l'IP d'un client à un sous-réseau, donc à un site, pour que les membres du domaine (et le DC-Locator) préfèrent un contrôleur de domaine de **leur propre site**. Un domaine démarre avec un seul `Default-First-Site-Name` ; on crée des sites pour un domaine **multi-sous-réseaux** (ou **multi-cluster**). Mode `Managed`.

![DC-Locator site-aware : le poste 10.0.2.42 est associé au sous-réseau 10.0.2.0/24, donc au site Lyon, et dirigé vers le DC local dc-lyon plutôt que dc-paris. SambaSite déclare les sites et sous-réseaux ; dcs[].site place chaque DC dans son site.](/assets/sites-flow.svg)

## Exemple

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaSite
metadata:
  name: paris
  namespace: ad
spec:
  domainRef:
    name: corp
  name: Paris
  subnets:
    - 10.0.1.0/24
    - 2001:db8:1::/64
  deletionPolicy: Delete
```

## Champs de `spec`

| Champ | Défaut | Description |
| --- | --- | --- |
| `domainRef.name` | — | Le `SambaDomain` servi (même namespace). |
| `name` | — | Nom du site (CN sous `CN=Sites,CN=Configuration`), p. ex. `Paris`. **Immuable.** |
| `subnets[]` | — | Sous-réseaux (CIDR, IPv4 ou IPv6) rattachés au site. L'ensemble est **imposé** : un sous-réseau retiré de la liste est délié. Un sous-réseau appartient à **un seul** site. |
| `deletionPolicy` | `Delete` | `Delete` supprime le site et ses sous-réseaux ; `Orphan` les laisse. `Default-First-Site-Name` n'est **jamais** supprimé. |

## Comportement

Le site et ses sous-réseaux sont réconciliés par l'agent (**PDC** uniquement) via `samba-tool sites`, de façon idempotente (l'état est lu dans l'annuaire, seules les différences sont écrites). Un sous-réseau lié hors-bande à ce site mais absent de la liste est délié.

À la suppression, l'agent retire les sous-réseaux puis le site. Un site qui **héberge encore un DC** ne peut pas être supprimé (`samba-tool` refuse) : la ressource reste `Ready=False` jusqu'à ce que le DC en soit sorti.

Pour **placer un DC** dans un site, posez [`SambaDomain.spec.dcs[].site`](/fr/reference/sambadomain/#plusieurs-dc-multi-dc) sur le jeu de DC : le DC rejoint directement le site (le premier DC provisionné reste, lui, dans `Default-First-Site-Name`).

:::note[Enregistrements SRV par site]
Une fois des DC présents dans un site, Samba publie les enregistrements `_ldap._tcp.<site>._sites.<domaine>` qui rendent le DC-Locator *site-aware* : un client dont l'IP tombe dans un sous-réseau du site est dirigé vers un DC de ce site.
:::

## `status`

| Champ | Description |
| --- | --- |
| `appliedSubnets[]` | Les sous-réseaux effectivement liés au site. |
| `conditions[]` | `Ready` et sa raison (`DomainDetached`, site non vide à la suppression…). |
