---
title: "Migration depuis un AD existant (`joinExisting`)"
---

`SambaDomain.spec.joinExisting` rejoint une forêt Active Directory existante au lieu de provisionner un domaine neuf. Le DC racine joint la forêt comme contrôleur de domaine inscriptible, puis l'opérateur transfère les rôles FSMO des DC d'origine vers les DC CNDS. Les DC d'origine peuvent alors être décommissionnés. La forêt et le SID sont conservés : c'est une migration *lift-and-shift*.

**La procédure est identique quelle que soit la source** — un AD **Windows**, un autre domaine **CNDS**, ou un **Samba AD autonome** géré hors de cet opérateur. `samba-tool domain join` parle les protocoles Active Directory standard (DRS, LDAP, Kerberos), donc l'opérateur reprend n'importe quel DC AD à l'identique, sans traitement spécifique au type de la source. La seule exigence réseau : les DC d'origine doivent être **joignables depuis le cluster** sur leurs ports AD **et leurs endpoints RPC** (DRSUAPI). Un DC annonce ses endpoints RPC par une adresse ; cette adresse doit être routable depuis les pods — le cas normal d'un AD sur un LAN/VLAN. (Une source derrière du NAT qui annonce une adresse interne non routable — p. ex. une VM en *masquerade* — fait échouer la réplication `DsAddEntry` : ce n'est pas une limite de l'opérateur mais de l'exposition réseau de la source.)

```yaml
apiVersion: cnds.dev/v1alpha1
kind: SambaDomain
metadata:
  name: corp
spec:
  realm: CORP.EXAMPLE.ORG          # DOIT être égal à joinExisting.realm
  management: Managed
  joinExisting:
    realm: CORP.EXAMPLE.ORG          # DOIT être égal à spec.realm (ce domaine EST la forêt rejointe)
    dcAddresses:                    # les DC inscriptibles existants (joignables depuis le cluster)
      - 10.0.0.10
    joinSecretRef:  # Secret: clés "username" et "password"
      name: join-creds
  dcs:
    - name: dc  # autant de DC CNDS que la cible
      count: 1
```

Le Secret de join porte des identifiants autorisés à promouvoir un DC dans la forêt (Domain Admin, ou un compte délégué équivalent). Ils servent une seule fois ; après le join, le DC s'authentifie avec son propre compte machine. Supprimez ou faites tourner le Secret ensuite.

Le join et la réplication se font en Kerberos, conformément au profil durci : le DC d'origine doit servir Kerberos aux adresses fournies.

## Déroulé

1. **Join.** Le DC racine rejoint la forêt comme DC inscriptible (réplication DRS depuis les `dcAddresses`), au lieu de provisionner. La zone DNS AD, le schéma et les objets viennent de la forêt existante.
2. **Reprise FSMO.** La convergence FSMO de l'opérateur transfère les 7 rôles depuis les DC d'origine vers les DC CNDS, selon `spec.dcs` — transferts **gracieux**, jamais de *seize* (un transfert gracieux exige que le propriétaire actuel soit vivant ; l'opérateur ne prend jamais un rôle de force à un DC qu'il ne peut pas prouver mort — cela risquerait un split-brain, [décision 0002](/fr/decisions/0002-multi-dc/)). Épinglez-les avec `spec.dcs[].roles` (voir [Cycle de vie](/fr/lifecycle/)).
3. **Décommission.** Une fois les rôles repris **et vérifiés** sur les DC CNDS, retirez les anciens DC côté source.

:::danger[Vérifiez la reprise des 7 rôles AVANT de retirer la source]
La condition `FSMORolesConverged` du `SambaDomain` indique l'état :

- `True` / `Converged` — les 7 rôles sont sur leur DC CNDS planifié : la source peut être retirée.
- `False` / `Converging` — des rôles se déplacent encore (normal, quelques secondes).
- `False` / `TransferBlocked` — un rôle est coincé depuis >10 min : le propriétaire actuel est injoignable ou parti. **Ne retirez pas la source dans cet état.**

```bash
kubectl get sambadomain corp -o jsonpath='{.status.conditions[?(@.type=="FSMORolesConverged")].reason}'
```

Si vous retirez la source **avant** `Converged`, les rôles non transférés restent orphelins sur un DC mort : le transfert gracieux ne peut plus aboutir (plus de propriétaire vivant), et l'opérateur ne les *seize* pas tout seul (il ne peut pas distinguer « mort » de « partitionné »). Le domaine reste alors en `TransferBlocked`.
:::

### Si la source est morte avant la fin du transfert

Si la source est **définitivement** partie (panne matérielle, suppression prématurée) et que des rôles sont bloqués, affirmez explicitement qu'elle est morte pour qu'un DC CNDS survivant *seize* les rôles restants et nettoie ses métadonnées (`remove-other-dead-server`) :

```bash
kubectl annotate sambadomain corp \
  cnds.dev/decommission-source-dc=DC-0 \
  cnds.dev/decommission-source-confirm=yes-the-source-is-gone
```

`decommission-source-dc` = le **nom NetBIOS du serveur source** (tel qu'affiché par `samba-tool fsmo show`, p. ex. `DC-0`), pas un nom de pod. La confirmation est votre garantie humaine que la source est morte (et non juste injoignable) : c'est exactement ce que le modèle formel exige pour que le *seize* soit sûr ([preuve FSMO](/fr/high-availability/)). L'opérateur refuse ce chemin pour un DC qu'il gère lui-même (cas de l'éviction) ou pour lui-même. Une fois les métadonnées parties, `FSMORolesConverged` repasse à `Converged`.

:::caution[C'est un *seize* forcé — n'affirmez « morte » que si elle l'est vraiment]
    Si la source est en réalité vivante mais partitionnée, ce seize crée un split-brain. Préférez toujours la reprise gracieuse (source vivante) ; ce chemin est une récupération de panne.
:::

:::caution[`joinExisting` est immuable]
Ce champ ne se pose qu'à la création du `SambaDomain`. `spec.realm` doit être égal à `joinExisting.realm`, et `spec.restore` et `spec.joinExisting` sont mutuellement exclusifs.
:::

## Voir aussi

- Pour qu'un serveur de fichiers rejoigne un AD Windows externe **sans** le reprendre : [`SambaFileServer.spec.externalDomain`](/fr/reference/fileserver/).
- Pour un réplica en lecture seule en périphérie : [`SambaDomainRO`](/fr/reference/rodc/).
