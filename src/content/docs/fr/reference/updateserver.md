---
title: "UpdateServer"
---

> Vue d'ensemble du sous-système : [Mises à jour Windows (remplacement WSUS)](/fr/windows-updates/). Stockage, backend OCI, signature et observabilité : [Stockage, OCI & signature](/fr/reference/updates-storage/).

`UpdateServer` (`updsrv`) vit dans la **zone isolée** : c'est l'endpoint MS-WUSP que les clients Windows scannent (déploiement `update-server` + Service), lisant la même destination que le miroir écrit. C'est un `Deployment` permanent.

```yaml
apiVersion: cnds.dev/v1alpha1
kind: UpdateServer
metadata:
  name: corp
  namespace: ad
spec:
  storage:                                  # le MÊME backend que le miroir écrit
    oci:
      repository: icr.example.com/updates/corp
      authSecretRef:
        name: icr-pull
      # caCertRef: {name: oci-ca}             # CA privée (airgap) : ConfigMap ca.crt
    # objectStorage: {bucketClass: ceph-bucket}          # (S3/OBC) l'opérateur provisionne l'ObjectBucketClaim
    # objectStorage: {existingClaim: update-store-obc}   # …ou réutilise un ObjectBucketClaim existant
  serve:
    serviceType: LoadBalancer               # l'IP que la GPO WUServer vise
    port: 8530
    includeSuperseded: false                # voir ci-dessous
status:
  phase: Ready
  endpoint: "http://192.168.0.217:8530"     # ← GPO WUServer/WUStatusServer
  offeredUpdates: 1
```

En mode OCI, le serveur lit l'artefact `_catalog` au démarrage (tout l'index en ~2 requêtes), puis tire la métadonnée et le contenu d'une mise à jour à la demande, en Range. Le choix du backend `storage` est détaillé dans [Stockage, OCI & signature](/fr/reference/updates-storage/).

`spec.hibernation: true` met le Deployment du serveur à **zéro réplica** (storage, Service et approbations gardés) ; retirer le champ le relance. Voir [Hibernation](/fr/lifecycle/#hibernation).

`serve.includeSuperseded` : par défaut le serveur n'offre que la dernière révision non supersédée de chaque mise à jour. Pour patcher un client très en retard, bloqué sous un *servicing checkpoint* dont le dernier cumulatif n'est pas installable directement, mettez `includeSuperseded: true` pour offrir aussi un cumulatif intermédiaire supersédé.

`serve.annotations` : annotations posées sur le Service client-facing (p. ex. pour fixer l'IP LoadBalancer via l'IPAM du CNI).

## Champs transverses

Communs à `UpdateServer` ET `UpdateMirror` : `image` (image du conteneur, épinglée par digest ; vide = l'image par défaut configurée sur l'opérateur) ; `scheduling` (`nodeSelector`/`affinity`/`tolerations`/`priorityClassName`/`runtimeClassName` du pod) ; `resources` (requests/limits — prévoir ~1 Gi pour le pod `update-mirror`).

## Canal de provenance (`update-channel`)

En airgap répliqué, le miroir écrit un registre, celui-ci est répliqué vers un autre registre que lit le serveur. Un canal de lignée confirme que le serveur sert bien le store de ce miroir. Il se pose en label `cnds.dev/update-channel` sur le `UpdateMirror` et sur l'`UpdateServer` (en YAML/GitOps ou via le champ « Canal » de la [console web](/fr/console-web/)).

- Le miroir estampille la valeur du canal dans le catalogue (`index.channel`, qui vit dans l'artefact `_catalog` signé) : l'opérateur lit le label du `UpdateMirror` et passe `--update-channel` au CronJob. `UpdateMirror.status.lastRun.channel` remonte ce qui est réellement dans le catalogue publié.
- Le serveur relit le canal du store qu'il sert → `UpdateServer.status.channel`. L'opérateur le compare au label du serveur → condition `ChannelVerified` (`True`/Match, `False`/Mismatch si le store servi vient d'un autre canal, absente si le serveur n'a pas de label).

Le canal étant dans l'artefact signé, un store substitué ou mal répliqué est détecté (mauvais canal) et rejeté (`requireSignature`). Canal vide partout = fonctionnalité inactive.

## Diriger les postes vers le serveur

L'opérateur ne pose jamais de GPO. Créez-la via une `SambaGroupPolicy` (ruche `registry`) liée à l'OU cible.

**1. Pointer le poste** (`Software\Policies\Microsoft\Windows\WindowsUpdate`) :

- `WUServer` = `WUStatusServer` = `status.endpoint` de l'`UpdateServer` (verbatim, ex. `http://192.168.0.217:8530`)
- `DoNotConnectToWindowsUpdateInternetLocations` = 1 (DWORD) ; sous `…\AU` : `UseWUServer` = 1 (DWORD)

**2. Assigner le groupe** (client-side targeting, pour les anneaux), par OU :

- `…\WindowsUpdate` : `TargetGroupEnabled` = 1 (DWORD), `TargetGroup` = `"Pilote"` (le nom de groupe des `UpdateApproval`)

C'est du HTTP sur le port 8530 (MS-WUSP sur LAN de confiance). Une GPO fraîche peut demander plusieurs `gpupdate /force`.

:::note[Repointer un poste qui a déjà scanné un autre serveur → vider son datastore WUA]
Un poste **neuf** pointé d'emblée sur cet `UpdateServer` (GPO posée avant son premier scan) fonctionne immédiatement. Mais un poste qui s'est **déjà synchronisé ailleurs** (Windows Update sur Internet, ou un autre WSUS) garde dans son datastore local `C:\Windows\SoftwareDistribution\DataStore\DataStore.edb` les cookies et l'identité du serveur précédent ; après repointage il peut évaluer l'applicabilité de travers et n'offrir **aucune** mise à jour (voire `0x80248013 WU_E_DS_ROWEXISTS`). Forcez un datastore propre une fois :

```powershell
Stop-Service wuauserv,bits -Force
Rename-Item C:\Windows\SoftwareDistribution SoftwareDistribution.old
Start-Service bits,wuauserv            # la WUA reconstruit depuis le nouveau serveur
```

Ce n'est pas nécessaire pour un parc pointé sur le WSUS dès le départ par GPO.
:::

La [console web](/fr/console-web/) propose un pont assisté : sur la fiche d'un `UpdateServer`, « Diriger les postes vers ce serveur… » ouvre un formulaire de `SambaGroupPolicy` pré-rempli (`WUServer`/`WUStatusServer` = `status.endpoint`, `UseWUServer`, `DoNotConnectToWindowsUpdateInternetLocations`, et en option `TargetGroupEnabled`/`TargetGroup`). Rien n'est posé sans validation. La GPO créée porte l'annotation `cnds.dev/bridge-of: UpdateServer/<nom>` ; la fiche du serveur liste alors les postes dirigés et signale une GPO pointant encore une ancienne adresse.

![Fiche d'un serveur de mises à jour](/assets/ui/maj-serveur.png)

![Pont : GPO Windows Update pré-remplie](/assets/ui/pont-gpo-mises-a-jour.png)

## Vérifier

L'`UpdateServer` vérifie la signature cosign du catalogue au démarrage (`serve.verifyKeyRef`, voir [Signature](/fr/reference/updates-storage/#signature-cosign-referrer-oci-11)) ; le résultat est exposé en statut :

```bash
kubectl -n <ns> get updateserver <nom> \
  -o jsonpath='{.status.conditions[?(@.type=="SignatureVerified")].status}'
# True (reason Verified) — le serveur a validé la signature avant de servir
```

Un poste dirigé (GPO `WUServer` = `status.endpoint`) scanne, se voit offrir les mises à jour approuvées applicables, les télécharge en Range depuis le store, puis les installe.
