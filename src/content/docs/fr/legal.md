---
title: "Propriété intellectuelle et licences"
---

*Dernière mise à jour : 2026-12-12.*

:::caution[Ceci n'est pas un avis juridique]
Cette page décrit la posture de propriété intellectuelle et de licence de CNDS. Ce **n'est pas un conseil juridique**. Pour un usage en production, faites valider les points sensibles (brevets, marques, licences open source) par un **avocat ou un conseil en propriété industrielle**.
:::

CNDS est un projet **open source** publié sous licence **Apache 2.0**. Il n'est **pas commercialisé**. La licence Apache 2.0 fournit elle-même la clause de **non-garantie** et de **limitation de responsabilité** (« fourni *EN L'ÉTAT* ») : c'est elle qui régit votre usage de CNDS, pas la présente page.

## Marques

Active Directory, Windows, Windows Server, WSUS et AD CS, ainsi que les autres marques ou noms de produits Microsoft cités, appartiennent au **Microsoft group of companies**. **Samba** est une marque de la **Software Freedom Conservancy** ; le projet est développé par la **Samba Team**. Les autres marques citées (Kubernetes, Keycloak, FreeRADIUS…) appartiennent à leurs titulaires respectifs.

CNDS n'est **ni affilié à, ni parrainé ou approuvé par** Microsoft, la Samba Team ou la Software Freedom Conservancy. Ces noms ne sont employés qu'à **titre de référence nécessaire** (art. L. 713-6, I, 3° du CPI) pour indiquer la compatibilité. Plusieurs composants de CNDS portent « Samba » dans leur nom (SambaCertEnrollment, SambaGroupPolicy, SambaRadius) ; l'usage de la marque dans ces noms reste une question ouverte, en cours de clarification.

## Licence de CNDS

Le code propre à CNDS (opérateur, agent, CRD, scripts de construction des images) est sous **Apache 2.0**. Les images publiées **agrègent** ce code et des composants tiers, chacun sous sa licence (voir *Composants tiers* et *Sources et notices*).

## Base protocolaire : spécifications publiques

Le **code développé par CNDS** implémente les **Microsoft Open Specifications** publiquement documentées. Il peut en reprendre les schémas publiés (WSDL, XSD, IDL) — la notice des Open Specifications l'autorise expressément — mais n'embarque **aucun autre code Microsoft** et ne résulte d'**aucune rétro-ingénierie de binaire**. *(Les composants tiers restent régis par leurs propres termes ; à notre connaissance, aucun ne procède par rétro-ingénierie de binaire — l'observation de protocole à partir de spécifications publiques, méthode de Samba, en est distincte.)*

**Brevets.** La notice de propriété intellectuelle de chaque spécification MS-* **n'accorde par elle-même aucune licence de brevet**. Microsoft publie dans sa [Patent and Program Map](https://aka.ms/AA9ufj8), document par document, le programme applicable et les brevets qu'il estime concernés. Ses engagements publics (*patent pledges*) prévoient qu'il n'opposera pas de brevets absents de cette carte, et qu'il n'opposera pas les brevets listés aux développeurs de projets open source non commerciaux ; ce second engagement ne s'étend **ni à la distribution commerciale, ni à la simple utilisation** du logiciel. **CNDS ne garantit pas l'absence de brevets applicables** : consultez la Map pour les spécifications qui vous concernent.

Le caractère **non commercial** de CNDS a donc une portée juridique : Microsoft range dans la « distribution commerciale » tout revenu lié au logiciel (par exemple un service payant dont dépendrait l'accès aux mises à jour).

Principales spécifications MS-* mises en œuvre dans CNDS (liste non exhaustive). La garantie ci-dessus (« aucun autre code Microsoft, aucune rétro-ingénierie de binaire ») porte **uniquement** sur les lignes « code CNDS » :

| Spécification | Titre | Implémenté par | Où dans CNDS |
| --- | --- | --- | --- |
| [MS-WUSP](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-wusp/) | Windows Update Services: Client-Server Protocol | code CNDS | `UpdateServer` |
| [MS-WSUSSS](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-wsusss/) | Windows Update Services: Server-Server Protocol | code CNDS | `UpdateMirror` |
| [MS-XCEP](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-xcep/) | X.509 Certificate Enrollment Policy Protocol | go-ces | `SambaCertEnrollment` (CEP) |
| [MS-WSTEP](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-wstep/) | WS-Trust X.509v3 Token Enrollment Extensions | go-ces | `SambaCertEnrollment` (CES) |
| [MS-WCCE](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-wcce/) | Windows Client Certificate Enrollment Protocol | go-ces | enrôlement de certificats |
| [MS-ICPR](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-icpr/) | ICertPassage Remote Protocol | go-ces | enrôlement de certificats |
| [MS-SNTP](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-sntp/) | Network Time Protocol (NTP) Authentication Extensions | Samba (ntp_signd) + chrony | NTP signé servi par le DC |
| [MS-GPREG](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-gpreg/) | Group Policy: Registry Extension Encoding | code CNDS | `SambaGroupPolicy` |
| [MS-GPOL](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-gpol/) | Group Policy: Core Protocol | code CNDS | `SambaGroupPolicy` |
| [MS-GPPREF](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-gppref/) | Group Policy: Preferences Extension Data Structure | code CNDS | `SambaGroupPolicy` (Preferences / ILT) |
| [MS-ADTS](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-adts/) | Active Directory Technical Specification | Samba | annuaire, relations d'approbation, gMSA |

D'autres spécifications interviennent via des composants tiers (p. ex. MS-WSMV pour la collecte d'événements WEF, implémenté par OpenWEC).

## Samba

CNDS **construit et exécute Samba** (**GPL-3.0-or-later**) comme moteur du contrôleur de domaine (DC). Il le compile depuis les sources, avec deux **correctifs destinés à l'amont** : le NTP signé étendu (MS-SNTP ExtendedAuthenticator) et le passage en Kerberos du *join* RODC. Ces correctifs, minimes et publics, sont décrits dans [`hack/mssntp-14757/`](#sources-et-notices) (voir *Sources et notices* pour l'URL publiée avec chaque image). Toute image embarquant Samba en redistribue le code sous GPL.

### Schéma Active Directory

Les fichiers de **schéma** appartiennent à **Microsoft**. Samba les distribue sous une **licence particulière, distincte de la GPL**, qui n'autorise leur diffusion **qu'au sein de Samba ou d'une implémentation**, jamais isolément. CNDS ne les diffuse **qu'au sein de Samba**, sans modification.

## Sources et notices

Les images CNDS **embarquent** des composants sous copyleft (Samba, FreeRADIUS, et des paquets GPL de l'image de base). Conformément à la GPL :

- Le **code source correspondant** de chaque image — correctifs Samba et scripts de construction compris — est le dépôt [`cloudnative-ds/cnds`](https://github.com/cloudnative-ds/cnds) au tag correspondant à l'image (`v0.1.0` pour les images `:v0.1.0`). Les forks Samba amont sont épinglés par commit dans les Containerfiles.
- Les correctifs Samba (NTP signé étendu **et** *join* RODC Kerberos) sont dans ce dépôt, sous `hack/mssntp-14757/`.
- Un **SBOM** listant les licences des dépendances compilées dans les binaires (dont go-ces) est attaché à chaque image et récupérable avec cosign, ex. `cosign download sbom ghcr.io/cloudnative-ds/cnds/operator:v0.1.0`. Chaque image porte aussi une provenance de build SLSA et une signature cosign keyless.
- Le code **Apache 2.0** de CNDS (agent, opérateur) forme avec ces composants un **agrégat** au sens de la GPLv3 : programmes distincts, **aucune liaison** avec les bibliothèques de Samba, dialogue par commandes et protocoles — chaque partie conserve sa licence.

## Licences Microsoft

CNDS remplace des composants **côté serveur** d'Active Directory, mais **vos postes et serveurs Windows restent soumis aux licences Microsoft**. L'obtention et la conformité des **licences Microsoft** applicables à votre parc — systèmes Windows (poste et serveur), CAL le cas échéant, clés en volume pour l'[activation (ADBA)](/fr/reference/volume-activation/) — relèvent **de votre responsabilité**. CNDS est fourni *EN L'ÉTAT*, sans garantie ; la responsabilité de ses contributeurs est limitée dans les conditions prévues par la licence Apache 2.0.

## Contenu des mises à jour Windows

CNDS ne redistribue pas sa propre copie du contenu de mise à jour Microsoft : `UpdateMirror` **récupère** les mises à jour depuis les serveurs de Microsoft dans **votre stockage**, puis `UpdateServer` les **ressert à vos postes**. Il vous revient de vérifier que vos licences et les **conditions de Microsoft Update** vous autorisent à télécharger et à redistribuer ces contenus en interne. Les protocoles eux-mêmes sont publics — Microsoft en publie d'ailleurs une implémentation de référence en C# — ce qui ne dit rien des droits attachés aux contenus.

## Composants tiers

CNDS **exécute** certains composants (dans ses images) et **s'interface** avec d'autres (que vous déployez). À l'exception de **Samba** (correctifs décrits plus haut), CNDS ne modifie pas ces composants. Chacun garde **sa licence** ; consultez le fichier NOTICES/SBOM de l'image et chaque projet pour la **version** et les **termes exacts**.

| Composant | Rôle vis-à-vis de CNDS | Licence (SPDX) |
| --- | --- | --- |
| [Samba](https://www.samba.org/) | Exécuté — moteur du DC/annuaire | GPL-3.0-or-later |
| [FreeRADIUS](https://freeradius.org/) | Exécuté — `SambaRadius` | GPL-2.0-only ¹ |
| [go-ces](https://github.com/Exonical/go-ces) | Bibliothèque — serveur CEP/CES | MIT |
| [cert-manager](https://cert-manager.io/) | Prérequis — émetteur des certificats TLS | Apache-2.0 |
| [OpenWEC](https://github.com/cea-sec/openwec) | S'interface (par GPO) — collecteur WEF | GPL-3.0-only |
| LoadBalancer au choix ([MetalLB](https://metallb.io/), Cilium L2, kube-vip…) | **Optionnel** — CNDS écrit seulement les annotations que vous fournissez sur le Service du DC ; **agnostique** | MetalLB : Apache-2.0 (selon le projet retenu) |
| [Keycloak](https://www.keycloak.org/) | S'interface — IdP côté fédération | Apache-2.0 |

¹ La version embarquée de FreeRADIUS fixe l'identifiant exact (GPL-2.0-only vs GPL-2.0-or-later) ; il est reporté dans le SBOM de l'image.

## Éditeur et hébergeur

CNDS est un projet open source **non commercial**. Conformément à l'article 1-1, II de la LCEN, l'éditeur non professionnel du site peut préserver son anonymat vis-à-vis du public ; son identité est tenue à la disposition de l'autorité judiciaire auprès de l'hébergeur.

Le site est publié via **GitHub Pages**. Hébergeur : **GitHub, Inc.**, c/o Corporation Service Company, 2710 Gateway Oaks Drive, Suite 150N, Sacramento, CA 95833-3505, États-Unis (société de droit américain ; contact : legal-support@github.com, [support.github.com](https://support.github.com)) — adresse publiée par GitHub pour la signification d'actes. Le domaine `cnds.dev` est enregistré via **OVH** (bureau d'enregistrement).

---

*Sigles : ADBA = Active Directory-Based Activation ; CAL = Client Access License ; CEP/CES = Certificate Enrollment Policy/Service ; CRD = Custom Resource Definition ; DC = contrôleur de domaine ; GPO = Group Policy Object ; IdP = fournisseur d'identité ; RODC = contrôleur de domaine en lecture seule ; WEF = Windows Event Forwarding ; gMSA = group Managed Service Account.*
