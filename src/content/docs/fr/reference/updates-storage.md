---
title: "Stockage, OCI & signature"
---

> Vue d'ensemble du sous-système : [Mises à jour Windows (remplacement WSUS)](/fr/windows-updates/). Ressources : [UpdateMirror](/fr/reference/updatemirror/), [UpdateServer](/fr/reference/updateserver/), [UpdateApproval](/fr/reference/updateapproval/).

Cette page couvre ce que `UpdateMirror` (écriture) et `UpdateServer` (lecture) partagent : les destinations de stockage, le backend OCI, la signature du catalogue, et l'observabilité/sécurité du sous-système.

## Destinations (`storage`)

`storage` choisit exactement un backend, servi en HTTP Range (requis par BITS et la WUA) :

| backend | `UpdateMirror` | `UpdateServer` | notes |
|---|:--:|:--:|---|
| **`objectStorage`** (S3/Ceph via ObjectBucketClaim) | ✓ | ✓ | `index.json` + `meta/<guid>.xml` + `content/<fichier>` |
| **`oci`** (registre OCI) | ✓ | ✓ | 1 mise à jour = 1 artefact ; catalogue `_catalog` ; voir plus bas |
| **PVC local** / `--local-dir` | — (CLI seulement) | ✓ (pré-chargé) | arborescence `index.json`/`meta/`/`content/` |

Le miroir écrit une destination unique depuis l'URL Microsoft ; le serveur lit la même destination. La traversée de l'airgap est la réplication de cette destination entre zones (réplication de registre OCI `oras cp`/Zot/Harbor, synchronisation de bucket S3, ou support physique) ; c'est un geste d'ops, pas orchestré par l'opérateur. En demi-airgap, miroir et serveur visent la même destination, sans réplication.

## Backend OCI

Le backend OCI fait du registre le store, via oras-go (daemonless, sans registre-produit dédié) :

- **1 mise à jour = 1 artefact OCI** taggé par son GUID : config = l'`Entry` structuré (`application/vnd.cnds.update.config.v1+json`), layers = le XML de métadonnée (`…metadata.v1+xml`) et le `.cab` brut (`application/vnd.microsoft.update.cab`), annotations = les faits immuables (`dev.cnds.update.kb/title/supersedes/…`).
- **Artefact `_catalog`** = l'index complet et les digests de blobs (métadonnée par GUID, contenu par nom) : le serveur reconstruit son catalogue en 2 requêtes au lieu d'un GET par mise à jour.
- Le `.cab` est poussé brut (pas de gzip) et servi tel quel en Range. L'intégrité vient de la réplication de registre (sha256 natif) et de la signature cosign.

## Signature (cosign, referrer OCI 1.1)

Le miroir signe le catalogue publié, la zone isolée le vérifie avant de servir. CNDS appelle le code de cosign lui-même : l'artefact est identique à ce que produit `cosign sign`, donc Harbor (≥ 2.15) et zot l'affichent en `signature.cosign`, et `cosign verify` le valide. La signature est un referrer OCI 1.1 rattaché au `_catalog`, pas le tag `.sig` historique. Une seule signature couvre tout le store (le catalogue référence tout le contenu par digest sha256).

La signature est à clé et airgap-native : pas de Fulcio, pas de Rekor, aucun réseau hors du registre. Générez la paire : `cosign generate-key-pair k8s://<ns>/cosign-updates` (crée un Secret `cosign.key`/`cosign.pub`/`cosign.password`).

```yaml
# UpdateMirror
spec:
  signing:
    keyRef:  # Secret : cosign.key (+ cosign.password)
      name: cosign-updates
---
# UpdateServer
spec:
  serve:
    verifyKeyRef:  # Secret : cosign.pub
      name: cosign-pub
    requireSignature: true              # refuse de servir si non signé / invalide
```

- **Miroir** (`spec.signing.keyRef`) : Secret de la clé privée. L'opérateur la monte en fichier (`/etc/cosign`, jamais `k8s://` — le miroir garde zéro accès API) et passe `--sign-key` + `COSIGN_PASSWORD`. Après chaque synchronisation OCI réussie, il signe `<repo>:_catalog`.
- **Serveur** (`spec.serve.verifyKeyRef` + `requireSignature`) : Secret de la clé publique (`cosign.pub`), monté en `/etc/cosign-verify`. Le serveur vérifie la signature au démarrage, avant de servir. Avec `requireSignature: true` il refuse de servir une signature absente ou invalide (fail-closed) ; sinon il avertit et sert.

:::danger[Un store OCI est TOUJOURS signé et vérifié — sinon, utilisez S3]
Servir du contenu de registre non vérifié est refusé par conception (2026+ : un registre est un maillon de confiance de trop s'il n'est pas signé). CNDS **impose à l'`apply`** (validation CEL, messages explicites) :

- `UpdateMirror` en `storage.oci` ⟹ `spec.signing` **obligatoire** (le catalogue est cosign-signé).
- `UpdateServer` en `storage.oci` ⟹ `serve.verifyKeyRef` + `serve.requireSignature: true` **obligatoires** (vérification fail-closed au démarrage).

Une signature n'a de valeur que sur un transport intègre : poussée/lue en clair (HTTP), un MITM échange catalogue **et** signature ensemble. Donc **`storage.oci.plainHTTP: true` est incompatible avec la signature** (rejeté) — et comme l'OCI exige la signature, un registre OCI doit être **TLS** (donnez-lui un cert, pointez `storage.oci.caCertRef` sur sa CA).

Pas de TLS / pas de signature possible ? → **`storage.objectStorage` (S3)**, dont l'intégrité vient du bucket (pas de cosign). C'est la seule voie non signée.
:::

Quand `verifyKeyRef` est posé, le serveur remonte `UpdateServer.status.signature` — `{mode: verify|require, verified, digest, checkedAt, error}` — et une condition `SignatureVerified` (`True`/Verified, ou `False`/VerificationFailed avec l'erreur). Côté miroir, `UpdateMirror.status.lastRun.signedDigest` porte le digest du `_catalog` signé et `status.lastRun.signedAt` la date de première observation ; vide = catalogue non signé.

Les deux côtés exposent le digest du `_catalog` — `UpdateServer.status.catalogDigest` côté serveur, `UpdateMirror.status.lastRun.catalogDigest` côté miroir. Digests égaux = le serveur sert exactement le catalogue publié ; différents = réplication en retard. C'est le signal de fraîcheur airgap, valable pour tout serveur, signé ou non.

:::caution[Le registre doit être en HTTPS pour signer/vérifier]
cosign exige le registre en HTTPS : après avoir trouvé le referrer, il refait une sous-requête en HTTPS, indépendamment d'`--oci-plain-http`. Un registre plain-HTTP ne peut donc ni signer ni vérifier. Les registres Harbor/zot sont en HTTPS. Pour un registre in-cluster, montez-le en HTTPS (par exemple zot + cert-manager). Avec une CA publique, les racines système suffisent ; avec une CA privée (airgap), déclarez `caCertRef` (CRD) ou `--oci-cacert` (CLI) pour que miroir et serveur fassent confiance à la CA interne.
:::

Signature = concern OCI uniquement (S3 et local n'ont pas de registre où attacher un referrer). Si le registre n'expose pas l'API `/referrers` (vieux `registry:2`), cosign écrit un tag de fallback transparent.

La signature est un **referrer OCI 1.1** du catalogue, listé par l'API referrers standard :

```bash
curl -s --cacert ca.crt https://<registre>/v2/<repo>/referrers/<digest-du-_catalog> | grep artifactType
# "artifactType":"application/vnd.dev.cosign.artifact.sig.v1+json"
```

## Observabilité

- **`update-server`** (Deployment) : métriques Prometheus sur le port `update-metrics` (9100, scrapé par l'`agentPodMonitor`) — `cnds_update_up`, `_offered_updates`, `_clients_total`, `_content_requests_total`, `_content_bytes_total`… L'opérateur agrège `cnds_component_ready{component="updateserver"}`.
- **`update-mirror`** (CronJob) : logs slog JSON ; l'événement `mirror run complete` porte les compteurs (`categories`, `updates`, `software`, `content_files`, `content_bytes`, `duration_s`), exploitables par Loki ou un SIEM. Métriques Prometheus d'un job batch : via Pushgateway (option).

## Sécurité

- Chaque composant (`update-server`, `update-mirror`) a sa propre image `FROM scratch` (un binaire, pas de shell), non-root, rootfs en lecture seule.
- Le miroir ne fait de TLS sortant que vers Microsoft, validé contre un bundle CA scopé (`sslCertBundleRef`), pas le trust système.
- L'intégrité de bout en bout repose sur la signature Authenticode Microsoft du `.cab`, vérifiée par la WUA du poste à l'installation, indépendamment du transport. Le serveur ne sert que des payloads signés Microsoft ; le handler `CommandLineInstallation` n'est jamais servi.
- La provenance du store repose sur la signature cosign du catalogue (referrer OCI 1.1) : la zone isolée refuse (`requireSignature`) un catalogue non signé par la clé du miroir.
