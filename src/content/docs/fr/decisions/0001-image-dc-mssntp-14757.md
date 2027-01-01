---
title: "0001 — Image DC : build Samba maison pour le NTP signé (MS-SNTP Extended, bug #14757)"
---

**Problème.** Un contrôleur de domaine AD sert l'heure à ses membres, **signée** (MS-SNTP) pour qu'ils en vérifient l'authenticité. Le déclencheur de la forme **ExtendedAuthenticator** (requête 120 octets, dérivation AES) n'est **pas l'OS du client mais le niveau fonctionnel du DC** : la spec [MS-SNTP](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-sntp/478bf16b-78a9-4aa0-92c6-f798174dd119) impose `ExtendedAuthenticatorSupported = vrai` **dès que le DC est à FL ≥ 2012** — donc **tout client Windows** (WS2022, Win10/11, WS2025…) l'envoie dans un domaine FL2012+. Le `ntp_signd` d'un **Samba publié ne sait pas la signer** : bug Samba [#14757](https://bugzilla.samba.org/show_bug.cgi?id=14757), toujours **NEW** (aucun merge au 2026-12-15). Conséquence : **dans un domaine FL2012+ (dont FL2016, le défaut courant), un DC Samba stock n'est pas une source de temps fiable** pour ses membres en `NT5DS` (ils reçoivent « no time data ») → dérive → **Kerberos (skew > 5 min) et autoenroll cassent**. À **FL ≤ 2008R2**, le client envoie la requête **classique** (68 octets) que le Samba stock signe.

**Décision.** L'image DC « en avance » est un **build maison** d'une préversion Samba (branche `mssntp-ext` de Marcel Ritter) + chrony patché, **uniquement** pour signer l'Extended authenticator. On **assume** ce fork, on **documente** son origine, on le **rebase sur les releases de sécurité Samba**, et on fixe un **critère de retour** sur un Samba publié. On ne le présente jamais comme « Samba standard ».

**Règle de choix de l'image = le niveau fonctionnel du domaine** (c'est le FL du DC qui déclenche l'Extended, pas l'OS du client) :

| FL du domaine | Image DC | Heure signée |
|---|---|---|
| **≤ 2008R2** | **standard** (Samba stock) | classique (68 o), servie par le stock |
| **≥ 2012** (dont **2016**, défaut usuel) | **2025** (fork #14757) | Extended (120 o), exige le fork |

## Pourquoi c'est requis dès FL2012+ (et pas un cas « WS2025 » niche)

CNDS exploite un annuaire compatible Active Directory bâti sur **Samba**, de façon cloud-native sur Kubernetes : c'est **Samba** qui fournit l'alternative open source à AD, CNDS en est la couche d'orchestration. Comme le déclencheur est le **FL du domaine**, dès qu'on vise un FL moderne (**2016** est le défaut usuel), **tous** les clients Windows demandent l'Extended — et sans fork, l'heure signée est inutilisable, donc Kerberos dérive. L'image en avance n'est donc **pas** un opt-in « WS2025 » marginal : elle est nécessaire à l'**heure signée de tout domaine FL2012+**.

## Ce qui marche SANS le fork

- **NTP simple** (chrony `:123`, non signé) : tout FL, Samba stock.
- **MS-SNTP signé classique** (68 o) : le `ntp_signd` d'un Samba publié le sert — mais **uniquement à FL ≤ 2008R2** (en deçà, le client n'active pas l'Extended).
- **MS-SNTP signé Extended** (120 o) : requis **dès FL2012+**, quel que soit le client → **exige le fork**.

⟹ L'image **standard** (Samba stock) sert l'heure signée **seulement à FL ≤ 2008R2** ; pour un domaine **FL2012+**, l'image **en avance** est nécessaire (ou bien les clients forcent l'auth legacy via la GPO `SignatureAuthAllowed=0`, ou utilisent un NTP externe). *Prouvé live 2026-12-16 : un client WS2022 dans un domaine FL2016 sur l'image standard reçoit « no time data » ; le même cas WS2025 sur l'image en avance synchronise (Source = le DC) ; et un WS2022 dans un domaine FL2008R2 sur l'image standard synchronise en **classique** (Source = DC, sc_verify `NERR_Success`).*

:::caution[Sens unique — temporaire, le temps de l'écart de version]
Tant que l'image en avance porte une **pré-release de Samba** (4.26.0pre1) plus récente que l'image standard (4.24.x), un domaine provisionné dessus **ne peut pas revenir à l'image standard** : ce serait un **downgrade de la base** de l'annuaire, refusé par Samba (et bloqué par le garde-fou de version de l'agent). Le choix se fait donc **à la création du domaine**. **Cette restriction est transitoire** : elle disparaît dès que l'écart de version se referme — quand [#14757](https://bugzilla.samba.org/show_bug.cgi?id=14757) est **mergé dans une release** (l'image standard peut alors le porter) ou quand le **Samba de l'image standard atteint 4.26**. Choisissez donc l'image **selon le FL visé** : FL2012+ (dont FL2016) ⇒ image en avance pour l'heure signée ; FL ≤ 2008R2 ⇒ image standard.
:::

## Assumer le fork, proprement

Le vrai risque d'un DC (actif **Tier 0**) n'est pas la « non-standardité » du binaire mais la **cadence de patch sécurité**. Donc :

- **Provenance documentée** : branche, auteur, modifications, raison (cette ADR + la recette de build).
- **Rebase sur les releases de sécurité Samba** : un correctif CVE Samba doit arriver dans l'image sans attendre.
- **Pas de publication** de l'image comme « Samba standard » : l'origine est explicite.

## Critère de retour sur une release publiée

Abandonner le fork et builder sur un **Samba publié** dès que **les deux** correctifs suivants sont dans une **release** :

1. le support MS-SNTP Extended ([#14757](https://bugzilla.samba.org/show_bug.cgi?id=14757)) ;
2. le correctif restore-DNS (voir `hack/samba-restore-dns-bugzilla.md`).

**État au 2026-12-15 :** [#14757] toujours **NEW**, aucun merge → le fork reste nécessaire. À re-vérifier à chaque cycle de release Samba.

## Liens

- [Bug Samba #14757 — MS-SNTP extended authenticator in ntp_signd](https://bugzilla.samba.org/show_bug.cgi?id=14757)
- [MS-SNTP — Authentication Response Behavior](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-sntp/368e442b-9507-4f1e-8ca5-9758d6e36dc8)
