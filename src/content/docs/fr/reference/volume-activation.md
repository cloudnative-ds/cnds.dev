---
title: "Activation en volume (ADBA)"
---

L'**activation basée sur Active Directory** (ADBA, *Active Directory-Based Activation*) active les postes Windows sous licence en volume **via l'annuaire**, sans serveur KMS (pas de service sur le port 1688) ni émulateur. Un objet d'activation est stocké une fois dans la partition de **configuration** de la forêt ; les postes joints au domaine s'activent **automatiquement** en le lisant.

CNDS **héberge** cet objet dans son annuaire : la classe `msSPP-ActivationObject` et le conteneur `CN=Activation Objects,CN=Microsoft SPP,CN=Services,CN=Configuration` sont présents dans le schéma Samba. **CNDS ne manipule jamais votre clé de licence** : l'objet est créé par l'outillage Windows avec votre clé, puis validé par le service d'activation Microsoft.

:::note[Composant équivalent Microsoft]
L'ADBA s'appuie sur des mécanismes et des outils Microsoft publiquement documentés. `Active Directory`, `Windows` et `Windows Server` sont des marques de Microsoft. Voir la page [propriété intellectuelle et licences](/fr/legal/).
:::

:::note[Votre clé reste chez vous]
Par conception, **CNDS ne détient jamais de CSVLK**. L'objet d'activation est créé avec **votre** clé de contrat volume, depuis **votre** outillage Windows, et validé par Microsoft ; CNDS fournit et **sert l'annuaire** qui l'héberge (schéma et conteneurs présents). L'activation de bout en bout se **valide dans votre environnement**, avec votre clé et un poste Windows — comme toute intégration ADBA.
:::

## Prérequis

- **Schéma** : la forêt doit être au schéma **Windows Server 2012 (ou ultérieur)**. Un domaine CNDS provisionné au niveau fonctionnel adéquat le fournit.
- **CSVLK** (*KMS host key*) : votre **clé de licence en volume**, émise par Microsoft. **CNDS n'en fournit aucune et n'en stocke aucune** — voir [Obtenir la CSVLK](#obtenir-la-csvlk) ci-dessous.
- **Droits** : un compte membre du **« Licensing Security Group »**, ou disposant d'un **accès lecture/écriture** sur le conteneur `CN=Activation Objects,…`. L'appartenance Enterprise Admins n'est requise **que** pour créer ce groupe la première fois (script *Appendix A* de la doc Microsoft, qui crée le groupe `MS SPP Licensing Administrators` et lui donne `GenericAll` sur le conteneur).

## Obtenir la CSVLK

On ne **génère pas** la CSVLK : Microsoft l'émet dès lors que vous avez un **contrat de licences en volume** (EA, Open Value, MPSA, CSP…). Pour la récupérer :

1. **Microsoft 365 admin center** → **Billing → Your products → Volume licensing → Downloads & keys**.
2. Survolez le produit visé → **View keys**.
3. Prenez la clé de **type KMS** correspondant au **produit ET à l'édition** à activer (Windows 11 Enterprise, Windows Server 2022, Office…). Cette clé KMS **est** la CSVLK.

*Repli* : l'ancien **VLSC** (Volume Licensing Service Center), section **Product Keys**.

:::tip[Si la clé n'apparaît pas]
Pour un produit très récent (p. ex. Windows Server 2025), la clé KMS peut n'être **pas encore publiée** dans le portail. Contactez alors le **Volume Licensing Support**. Il faut par ailleurs une **entitlement** pour ce produit **et** son édition.
:::

## Depuis quel poste

Depuis **n'importe quel ordinateur joint au domaine** exécutant **Windows Server 2012 / Windows 8 ou ultérieur** — **pas uniquement un serveur**. Deux voies :

- **Ligne de commande** `slmgr.vbs` (poste serveur **ou** client).
- **Assistant Volume Activation Tools** (rôle *Volume Activation Services*, Windows Server uniquement) → *CSVLK Installation wizard* → *Activate AD*.

L'accès administrateur local n'est pas nécessaire ; seul l'accès au conteneur l'est.

## Créer l'objet d'activation

### En ligne

```bat
slmgr.vbs /ad-activation-online <CSVLK> ["Nom de l'objet"]
```

Collecte les données Active Directory et active la forêt en ligne (le nom de l'objet est optionnel).

### Hors ligne (téléphone)

Quand l'accès Internet n'est pas disponible :

```bat
rem 1) obtenir l'Installation ID (IID)
slmgr.vbs /ad-activation-get-IID <CSVLK>

rem 2) appeler le service d'activation Microsoft avec l'IID → il renvoie un Confirmation ID (CID)

rem 3) appliquer le CID
slmgr.vbs /ad-activation-apply-cid <CSVLK> <Confirmation ID> ["Nom de l'objet"]
```

L'assistant Volume Activation Tools propose aussi la saisie du CID (activation par téléphone).

## Vérifier

- Lister les objets d'activation visibles : `slmgr.vbs /ao-list`.
- Inspecter l'objet (clé partielle, product ID KMS, éditions prises en charge, date) via **ADSI Edit** sur `CN=Activation Objects,CN=Microsoft SPP,CN=Services,CN=Configuration`, ou via Volume Activation Services. L'objet **n'est pas modifiable** ; pour le retirer : `slmgr.vbs /del-ao <DN|RDN>`.
- **Côté client** : un poste Windows Server 2012 / Windows 8+ sous licence en volume, en rejoignant le domaine, **s'active automatiquement** et le reste tant qu'il reste joint et en contact avec le domaine. Pour forcer l'ADBA seule : `slmgr.vbs /act-type 1`.

## Rôle de CNDS

CNDS **sert** l'objet depuis son annuaire (même mécanique d'hébergement que pour l'ancre NTAuth), sans jamais voir votre CSVLK. Une ressource `SambaVolumeActivation` destinée à **observer** l'état des objets (SKU, product ID, jamais la clé) et à garantir le conteneur est **prévue** ; en attendant, la création et la gestion se font avec l'outillage Windows ci-dessus.

## Références upstream

- [Déployer l'activation basée sur Active Directory](https://learn.microsoft.com/en-us/previous-versions/windows/it-pro/windows-server-2012-r2-and-2012/dn502534(v=ws.11))
- [Options Slmgr.vbs pour l'activation en volume (IID/CID, `/ad-activation-*`)](https://learn.microsoft.com/en-us/previous-versions/windows/it-pro/windows-server-2012-r2-and-2012/dn502540(v=ws.11))
- [MS-ADSC — classe `msSPP-ActivationObject`](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-adsc/0e118a4b-fc2a-48c5-ae7d-55ce9f6f9ea8)
