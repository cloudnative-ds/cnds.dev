---
title: "UpdateMirror"
---

> Vue d'ensemble du sous-système : [Mises à jour Windows (remplacement WSUS)](/fr/windows-updates/). Stockage, backend OCI, signature et observabilité : [Stockage, OCI & signature](/fr/reference/updates-storage/).

`UpdateMirror` (`updmir`) vit dans la **zone Internet** : il met en miroir la métadonnée et le contenu depuis Microsoft (MS-WSUSSS) et les écrit directement dans la destination choisie. C'est un `CronJob` (les mises à jour arrivent par vagues ; un pull périodique suffit).

```yaml
apiVersion: cnds.dev/v1alpha1
kind: UpdateMirror
metadata:
  name: corp
  namespace: ad
spec:
  upstream:                                 # QUOI mettre en miroir depuis Microsoft
    products:        ["Microsoft Server operating system-21H2"]
    classifications: ["Security Updates", "Critical Updates"]
    sslCertBundleRef:  # Secret : bundle « Microsoft Root CA 2011 » (TLS vers MS)
      name: ms-root-ca
    schedule: "17 3 * * *"                  # cron (défaut : nuit)
  storage:                                  # OÙ écrire (direct) — UN backend
    oci:                                    #   (a) registre OCI
      repository: icr.example.com/updates/corp
      authSecretRef:  #   dockerconfigjson (creds registre)
        name: icr-pull
      plainHTTP: false
    # objectStorage: {bucketClass: ceph-bucket}   # (b) bucket S3 (OBC)
```

La sélection est `upstream.products` × `upstream.classifications` ; c'est Microsoft qui classe les mises à jour (CNDS passe les GUID de catégories, le serveur Microsoft renvoie les membres). Le miroir streame le `.cab` de l'URL CDN Microsoft directement dans la destination (sha256 calculé au vol, SHA1 Microsoft vérifié en flux), sans fichier temporaire. En mode OCI le CronJob n'a aucun bucket ; en mode S3 il reçoit l'environnement de l'OBC.

Le choix du backend `storage` (S3 / OCI / PVC) et son comportement sont détaillés dans [Stockage, OCI & signature](/fr/reference/updates-storage/).

**Champs transverses** (communs à `UpdateMirror` et `UpdateServer`) : `image`, `scheduling`, `resources` — voir [UpdateServer](/fr/reference/updateserver/#champs-transverses). Prévoir ~1 Gi pour le pod `update-mirror`.

## Synchronisation incrémentale

Au début d'un run, le miroir lit l'index déjà publié et passe ses anchors MS-WSUSSS à Microsoft, qui ne renvoie que ce qui a changé depuis le dernier run. Les entrées inchangées sont réutilisées, ni re-téléchargées ni re-poussées ; seul le delta est traité. Une destination vierge (sans anchor) donne une synchronisation complète, par le même code. L'anchor est le curseur delta du protocole : une nouvelle mise à jour du mois revient toujours dans le delta. Un re-run passe ainsi de ~12 min à quelques dizaines de secondes. `--resync-categories`, ou l'absence d'index, force une synchronisation complète.

Les métadonnées CBS d'un gros cumulatif sont volumineuses une fois décompressées. Le miroir les récupère par petits lots ; prévoyez ~1 Gi pour le pod `update-mirror`.

## Rétention des payloads supersédés (`spec.retention`)

Chaque nouveau cumulatif en supersède d'anciens, dont le payload devient du poids mort. Le GC de rétention supprime le payload (`.cab`) d'une mise à jour supersédée, jamais sa métadonnée : l'arbre de supersédence et l'évaluation d'applicabilité côté client restent intacts.

```yaml
# UpdateMirror
spec:
  retention:
    keepSupersededFor: 90d     # GC le payload supersédé depuis > 90 jours
                               # (vide/absent = on garde tout, pas de GC — le défaut)
```

- La fenêtre se mesure depuis la date de publication de la mise à jour qui supersède. Une mise à jour de date inconnue n'est jamais GC'd. Formats : `90d`, `12w`, `720h` (un nombre nu vaut des jours).
- Compatible avec `includeSuperseded` : choisissez `keepSupersededFor` supérieur ou égal à l'âge du plus ancien poste à rattraper.
- Le catalogue cesse immédiatement de référencer le payload. En **S3 / local**, l'objet est supprimé tout de suite. En **OCI**, le payload est déréférencé (l'artefact est re-poussé sans sa couche de contenu) ; comme les registres n'autorisent pas partout le `DELETE` de blob (souvent HTTP 405), le blob orphelin est récupéré par le GC du registre (Harbor planifié, zot en ligne…). Planifiez ce GC côté registre pour libérer l'espace.

Le GC supprime des données ; il ne tourne que si `keepSupersededFor` est posé.

## CLI autonome (airgap complet sans opérateur)

Le binaire `update-mirror` est pilotable seul : `update-mirror run [--config fichier.yaml]`. Sans `--config` il lit `/etc/update-mirror/config.yaml` s'il existe, sinon les flags et l'environnement. Le fichier est l'équivalent standalone du CRD ; les flags explicites priment.

```yaml
# config.yaml
upstream:
  products:        ["Microsoft Server operating system-21H2"]
  classifications: ["Security Updates"]
  caBundle: /etc/ssl/ms/ca-bundle.pem       # chemin disque (pas un Secret)
storage:
  oci:
    repository: registry.interne/updates/corp
    plainHTTP: false
  # local: {dir: /var/lib/updates}          # écrire sur disque local (seed full-airgap)
  # s3: {}                                   # utiliser l'env du bucket (OBC)
```

Sous-commandes : `run` (mettre en miroir vers la destination), `inspect` (résumé de l'index d'un store S3), `diag` (`--auth-only` / `--s3-selftest`). Les identifiants restent hors fichier (dockerconfigjson `--oci-auth-file`, ou `OCI_USERNAME`/`OCI_PASSWORD` ; bucket via l'environnement OBC). Signature : `--sign-key <fichier|env://VAR|k8s://ns/secret>` + `COSIGN_PASSWORD` ; côté serveur `update-server --verify-key <...> [--require-signature]`.
