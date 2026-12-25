---
title: "Web console (Headlamp plugin)"
---

CNDS can also be administered from a **web console**: a plugin for [Headlamp](https://headlamp.dev), the Kubernetes
web interface. It brings the usage patterns of directory administration consoles (tree on the left, list
in the center, properties in a dialog, right-click) on top of CNDS resources.

The console is a **client**: it reads and writes the same resources (`cnds.dev/v1alpha1` and their ConfigMaps)
as a `kubectl apply` or a GitOps repository. Everything it produces is expressed as manifests, and everything
declared in YAML shows up in it.

![The cluster's domains](/assets/ui/domaines.png)

## Installation

The plugin installs like any Headlamp plugin: drop its `cnds` folder (`main.js` + `package.json`)
into the plugins directory (desktop Headlamp), or into the plugins volume of the cluster's Headlamp
deployment. The **CNDS** entry appears in the sidebar.

The interface is available in **English** (default) and **French**: it follows Headlamp's language selector
(Settings › Language).

No rights of its own: the console acts **with the Kubernetes rights of the logged-in user**. It tests them
(`SelfSubjectAccessReview`) and greys out what is not permitted, with a banner stating which right is missing. A
read-only team sees everything without being able to change anything.

## Principle: nothing is written without validation

Each creation, modification, or deletion is first **queued** (in the browser tab: the queue survives a page reload,
but passwords are never stored). The "pending change(s) — review and apply" link opens the **Pending changes**
panel: list of actions, full YAML, and the differences with what exists for a modification. You can then:

- **Apply to cluster** (in a safe order: ConfigMaps and Secrets created first and deleted last, parent OUs before
  their children);
- **Export YAML (GitOps)** for a GitOps repository, or **Copy** it, without writing anything to the cluster;
- undo one action, or **Cancel all**.

Each dialog has a **Manifest** toggle that shows the exact resource that will be produced.

![Pending changes panel](/assets/ui/modifications-en-attente.png)

## The consoles

| Console | Resources | What you do there |
|---|---|---|
| **Domains** | `SambaDomain`, DC pods | health (and history if Prometheus collects CNDS), controllers, conditions, configuration, events |
| **Users and Computers** | `SambaUser`, `SambaGroup`, `SambaOrganizationalUnit` | directory tree, account creation and properties, group membership |
| **Group Policy** | `SambaGroupPolicy` + ConfigMap `policy.json` | links, inheritance, modeling, adoption of GPOs created outside CNDS, report |
| **Policy Editor** | ConfigMap `policy.json` | administrative templates (ADMX), search, typed security options |
| **Account Policies** | `SambaDomain.spec.passwordPolicy`, `SambaPasswordPolicy` | password, lockout, fine-grained policies |
| **File Services** | `SambaFileServer` | shares, permissions, a user's effective access |
| **Certification Authority** | `SambaCertEnrollment`, `SambaCertRevocation`, `SambaTrustedCA` | enrollment services, templates, revocation, published CAs |
| **Service Accounts** | `SambaGMSA`, `SambaServiceAccount`, `SambaFederation` | gMSA, federation accounts, IdP adapter |
| **RADIUS Server** | `SambaRadius` | clients, authentication methods, shared secrets |
| **Sites and Services** | `SambaDomainRO` | read-only controllers (RODC) |
| **Updates** | `UpdateMirror`, `UpdateServer`, `UpdateApproval` | mirrors, servers, ring-based approvals, catalog signature and freshness |
| **Backup and Recovery** | `SambaDomainBackup`, `SambaDomainRestore` | backups, restore, disaster recovery |
| **DNS** | `SambaDNSRecord` | domain records |

### Domains

A domain's page gathers its health, its controllers (pod state, restarts and their cause, resources),
all its conditions, its configuration, and its events.

![Overview of a domain](/assets/ui/domaine-vue-ensemble.png)

![Domain controllers and their pods](/assets/ui/domaine-controleurs.png)

### Users and Computers

Only objects under the managed root OU (`spec.directory.rootOU`, `cnds` by default) are editable; the
built-in containers are shown, greyed out.

![Directory](/assets/ui/annuaire.png)

![Creating a user](/assets/ui/annuaire-nouvel-utilisateur.png)

### Group Policy

![Policy inheritance on an OU](/assets/ui/gpo-heritage.png)

![New GPO linked to an OU](/assets/ui/gpo-nouvelle.png)

![Modeling: resultant policy for a container](/assets/ui/gpo-modelisation.png)

The policy editor reads the administrative templates from the **central store**: ConfigMaps labeled
`cnds.dev/policy-definitions=true` in the domain's namespace (adding templates means adding a
ConfigMap), plus a set of templates built into the plugin. See [SambaGroupPolicy](/en/reference/grouppolicy/).

#### Loading administrative templates (central store)

Without a central store, the editor only offers the templates built into the plugin (Windows Update, CNDS
hardening, a few system settings). To have every Windows setting, or those of a vendor (browsers…), load their
`.admx` / `.adml` files into the domain's namespace.

The `hack/admx-to-configmaps.sh` script from the plugin's repository converts a folder of templates into ConfigMaps:
files converted to UTF-8 (Microsoft ships them as UTF-16), compressed, split into ConfigMaps of at most ~700 KiB and
labeled `cnds.dev/policy-definitions=true`. It writes the YAML to standard output: apply it, or commit it to your
GitOps repository.

```sh
# Usage: hack/admx-to-configmaps.sh <folder> <namespace> [languages=fr-FR,en-US] [prefix=admx]

# Windows templates: extract Microsoft's "Administrative Templates (.admx)" package (.msi)
7z x -oextracted "Administrative Templates (.admx) for Windows 11 ….msi"
hack/admx-to-configmaps.sh extracted cnds-corp en-US,fr-FR | kubectl apply --server-side -f -

# A vendor's templates (here Firefox), with a distinct prefix to not overwrite the previous ones
hack/admx-to-configmaps.sh ./firefox/windows cnds-corp en-US,fr-FR firefox | kubectl apply --server-side -f -
```

Add `--server-side`: the ConfigMaps exceed the size of the annotation that a classic `kubectl apply` writes.
The loaded templates replace the equivalent built-in templates (categories merged, duplicates hidden); only
the "CNDS hardening" folder remains.

The Policy Editor's **Central Store (ADMX definitions)** dialog shows each source (files, number of policies, parsing errors). It also
lets you import files from the workstation or remove a source, going through the pending changes. The full Windows 11
set contains about 3,600 policies.

### Account policies, files, PKI, RADIUS

![Account policies](/assets/ui/strategies-de-comptes.png)

![A user's effective access to a share](/assets/ui/fichiers-acces-effectif.png)

![Certificate authority](/assets/ui/pki.png)

![Authentication methods of a RADIUS server](/assets/ui/radius.png)

### Windows updates

Mirror (Internet zone) and server (isolated zone) are linked on screen by their channel or their destination; a
server's page shows the catalog signature, its freshness relative to the mirror, and the machines
directed to it. See [Windows updates](/en/reference/updateserver/).

![Update mirror](/assets/ui/maj-miroir.png)

![Update server](/assets/ui/maj-serveur.png)

### Backup, DNS

![Backup and recovery](/assets/ui/sauvegarde.png)

![DNS records](/assets/ui/dns.png)

## Bridges: the console proposes, the human validates

The operator never applies a GPO of its own accord. The console, however, **proposes** the common actions that
require one: a button opens a **pre-filled GPO form**, nothing is created before validation, and the
result is an ordinary `SambaGroupPolicy` (editable, versionable), all values under a `Policies` hive
— deleting the GPO removes them from the machines, with no tattooing.

| Where | Button | Pre-filled GPO |
|---|---|---|
| An `UpdateServer`'s page | Direct workstations to this server | `WUServer`/`WUStatusServer` = `status.endpoint`, `UseWUServer`, optional ring (`TargetGroup`) |
| Approval targeting a ring | Direct the workstations of ring "X" | the same, with the ring |
| A domain's page | Synchronize machine time with the DCs | Windows NTP client to the DC addresses |
| A domain's page | Point machine DNS to the DCs | domain DNS servers, suffix = realm (overrides DHCP DNS) |
| `SambaCertEnrollment` with `autoenroll: false` | Enable autoenrollment for a container | same values as the managed GPO, linked to a chosen OU |

![Bridge: pre-filled Windows Update GPO](/assets/ui/pont-gpo-mises-a-jour.png)

![Bridge: machine time on the DCs](/assets/ui/pont-gpo-heure.png)

Each GPO created this way carries the annotation `cnds.dev/bridge-of: <Kind>/<name>` (and `cnds.dev/bridge-role` when
a resource has several bridges, e.g. `time` / `dns` for a domain). The console uses it to list the
existing bridges ("already created"), and to **flag** without correcting a GPO that no longer matches (server
address or DC addresses changed).

## Limits

- The console only reads Kubernetes resources: objects created directly in the directory (joined
  machines, accounts made by hand) do not appear in it, except GPOs (listed via the domain status).
- Health history and metrics require Prometheus to collect CNDS (chart: `metrics.enabled` and
  `metrics.serviceMonitor.enabled`).
- Verifying that GPOs are applied still has to be done on a machine (`gpupdate /force`, `gpresult /r`).
