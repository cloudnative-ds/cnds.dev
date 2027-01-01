---
title: "GPO hors opérateur, adoption et durcissement"
---

Gérer les GPO créées en dehors de CNDS, les adopter sous gestion, et le comportement des valeurs de registre persistantes.

## GPO créées hors de l'opérateur

Une GPO créée hors de l'opérateur — à la main (`samba-tool gpo create`, RSAT), par un autre outil, ou laissée par un passage en mode `Detached` — s'applique aux clients mais n'est décrite par aucune `SambaGroupPolicy`.

Le détenteur du rôle PDC scanne périodiquement les `groupPolicyContainer` sous `CN=Policies` et compare au jeu possédé par les `SambaGroupPolicy` du domaine. Les GPO orphelines, hors les deux GPO par défaut du domaine, sont reportées dans une condition `GPOUnmanaged` sur le `SambaDomain` :

```console
$ kubectl get sambadomain corp -o jsonpath='{.status.conditions[?(@.type=="GPOUnmanaged")].message}'
2 group polic(y/ies) present in the directory but owned by no SambaGroupPolicy
(TEST machine domain {636791C8-...}, ...); created out of band — left in place for an admin to review/import/remove
```

L'opérateur ne supprime jamais une GPO étrangère : il la signale, et l'admin la revoit, la réimporte ou la retire. `GPOUnmanaged=False` (`AllManaged`) quand toute GPO est possédée par une `SambaGroupPolicy`.

### Adopter une GPO existante

Pour importer une GPO étrangère sous gestion plutôt que de la recréer, posez `spec.adoptGUID` avec le GUID affiché dans `status.unmanagedGPOs` :

```yaml
spec:
  domainRef:
    name: corp
  adoptGUID: "{DEA9807A-D7A1-4AE0-AB8C-D3B21CF1634B}"   # GPC existant, repris en place
```

À la première réconciliation, l'opérateur adopte ce GPC (`status.guid = adoptGUID`, sans doublon). Supprimer ensuite le CR (deletionPolicy `Delete`) délie et supprime proprement le GPC.

Tant que le CR ne déclare pas un aspect, l'opérateur prend la propriété seulement et laisse l'existant en place :

- `spec.registry` absent → le `Registry.pol` est conservé (pas réécrit vide) ;
- `spec.links` absent → les liens existants sont conservés (`links: []` signifie explicitement « aucun lien ») ;
- `spec.displayName` absent → le nom est conservé.

Déclarer un de ces champs le rend au contrôle du CR. Adopter une GPO puis la supprimer ne la détruit donc jamais entre-temps.

Pour pré-remplir le CR avant adoption, `SambaDomain.status.unmanagedGPODetails` donne, par GPO non gérée : ses `links` (DN des conteneurs), son `registry` (le `Registry.pol` décodé en `policy.json`, prêt pour un ConfigMap) et `otherExtensions` (les CSE non-Registry — préférences, scripts, sécurité — que CNDS ne reproduit pas).

## Valeurs persistantes (« tattooing »)

Windows ne retire une valeur de registre à la fin d'une GPO que si elle est écrite dans une ruche managée : `Software\Policies\…` ou `…\CurrentVersion\Policies\…`. Une valeur écrite ailleurs (par exemple `System\CurrentControlSet\Control\Lsa`) reste sur le poste après le retrait de la GPO — c'est le *tattooing*.

À chaque réconciliation, les clés d'une `SambaGroupPolicy` hors ruche managée sont reportées dans une condition `RegistryTattoo` sur la ressource :

```console
$ kubectl get sambagrouppolicy durcissement -o jsonpath='{.status.conditions[?(@.type=="RegistryTattoo")].message}'
1 registry key(s) write outside the managed Policy hives and will NOT revert when this GPO is
unlinked (System\CurrentControlSet\Control\Lsa); prefer typed security fields
```

La GPO s'applique quand même ; l'opérateur signale ce qui ne reviendra pas. `RegistryTattoo=False` (`AllManaged`) quand toutes les clés sont sous une ruche managée.

### Options de sécurité typées (`spec.securityOptions`)

Pour les *Security Options* NTLM/SMB, qui tatouent par nature, préférez les champs typés au registre brut. L'opérateur écrit une valeur explicite dans chaque état, ce qui permet de revenir en arrière en posant la valeur non durcie plutôt qu'en retirant l'entrée.

```yaml
spec:
  securityOptions:
    smbSigningClient: true        # LanmanWorkstation\…\RequireSecuritySignature = 1 (false = 0)
    smbSigningServer: true        # LanManServer\…\RequireSecuritySignature = 1
    lmCompatibilityLevel: 5       # Lsa\LmCompatibilityLevel 0–5 (5 = NTLMv2 only ; 3 = défaut moderne)
    outgoingNTLMTraffic: 2        # Lsa\MSV1_0\RestrictSendingNTLMTraffic 0=allow 1=audit 2=deny
```

Pour revenir en arrière, posez la valeur non durcie (`smbSigningClient: false`, `lmCompatibilityLevel: 3`, `outgoingNTLMTraffic: 0`) : l'opérateur la réécrit sur le client. Un champ nil n'est pas géré. Ces champs sont fusionnés avec `registry` et rendus côté Machine ; ils ne déclenchent pas l'alerte `RegistryTattoo`.

## Édition visuelle

La [console web](/fr/console-web/) édite les GPO visuellement : liens et héritage, modélisation, et un éditeur de stratégie qui lit les modèles d'administration (ADMX) et écrit le `policy.json`. Le contrat reste UI → JSON → ConfigMap → `SambaGroupPolicy`, et l'UI passe par des modifications en attente (différences, YAML, export GitOps) avant d'écrire.

- **Magasin de modèles** : les modèles d'administration sont des ConfigMaps étiquetées `cnds.dev/policy-definitions=true` dans le namespace du domaine. Ajouter des modèles revient à ajouter une ConfigMap. Un jeu de base est intégré au plugin.
- **Adoption** : une GPO créée hors CNDS apparaît dans la console avec ses extensions ; un bouton « Adopter dans CNDS » produit la `SambaGroupPolicy` correspondante (`adoptGUID`).
- **Tatouage** : les réglages qui tatouent le registre y sont signalés, comme par `RegistryTattoo`.

![Héritage des stratégies sur une OU](/assets/ui/gpo-heritage.png)

![Nouvelle GPO liée à une OU](/assets/ui/gpo-nouvelle.png)

