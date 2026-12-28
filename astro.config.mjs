// @ts-check
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

// https://astro.build/config
export default defineConfig({
	// Served via GitHub Pages on the custom domain cnds.dev (apex → base '/'). `site` drives
	// canonical URLs and the sitemap; the CNAME file in public/ pins the domain.
	site: 'https://cnds.dev',
	base: '/',
	// Dev server derrière Tailscale : Vite bloque par défaut les hosts non-localhost (MagicDNS .ts.net).
	vite: { server: { allowedHosts: true } },
	integrations: [
		starlight({
			customCss: ['./src/styles/custom.css'],
			title: 'CNDS',
			description:
				"CNDS — Cloud Native Directory Services : services d'annuaire d'entreprise sur Kubernetes (remplacement d'Active Directory)",
			logo: {
					light: './src/assets/cnds-lockup-on-light.svg',
					dark: './src/assets/cnds-lockup-on-dark.svg',
					replacesTitle: true,
				},
				favicon: '/favicon.svg',
				head: [
					{ tag: 'link', attrs: { rel: 'icon', href: '/favicon.ico', sizes: '32x32' } },
					{ tag: 'link', attrs: { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' } },
				],
				defaultLocale: 'root',
			locales: {
				root: { label: 'Français', lang: 'fr' },
				en: { label: 'English', lang: 'en' },
			},
			plugins: [],
			sidebar: [
				{ label: 'Vue d\'ensemble', slug: 'overview', translations: { en: 'Overview' } },
				{
					label: 'Démarrage',
					translations: { en: 'Getting started' },
					items: [
						{ label: 'Démarrage rapide', slug: 'getting-started', translations: { en: 'Quickstart' } },
						{ label: 'Installation (Helm)', slug: 'install', translations: { en: 'Installation (Helm)' } },
						{ label: 'Rejoindre un poste Windows', slug: 'join-windows', translations: { en: 'Join a Windows machine' } },
						{ label: 'Rejoindre un poste Linux', slug: 'join-linux', translations: { en: 'Join a Linux machine' } },
						{ label: 'Console web (plugin Headlamp)', slug: 'console-web', translations: { en: 'Web console (Headlamp plugin)' } },
					],
				},
				{
					label: 'Concepts',
					translations: { en: 'Concepts' },
					items: [
						{ label: 'Modèle de sécurité', slug: 'security', translations: { en: 'Security model' } },
						{ label: 'Modes de gestion (matrice)', slug: 'modes-de-gestion', translations: { en: 'Management modes (matrix)' } },
						{ label: 'Nommage et identité AD', slug: 'naming-identity', translations: { en: 'Naming and AD identity' } },
						{ label: 'DNS du domaine', slug: 'dns', translations: { en: 'Domain DNS' } },
						{ label: 'Haute disponibilité', slug: 'high-availability', translations: { en: 'High availability' } },
						{ label: 'Rôles FSMO', slug: 'fsmo', translations: { en: 'FSMO roles' } },
						{ label: 'Cycle de vie & mises à niveau', slug: 'lifecycle', translations: { en: 'Lifecycle & upgrades' } },
						{ label: 'Migration depuis un AD Windows', slug: 'migration', translations: { en: 'Migration from Windows AD' } },
						{ label: 'Mises à jour Windows (WSUS)', slug: 'windows-updates', translations: { en: 'Windows updates (WSUS)' } },
						{ label: 'Empreinte & comparatif (vs DC Windows)', slug: 'benchmark', translations: { en: 'Footprint & comparison (vs Windows DC)' } },
					],
				},
				{
					label: 'Référence',
					translations: { en: 'Reference' },
					items: [
						{
							label: 'Cœur du domaine',
							translations: { en: 'Domain core' },
							items: [
								{ label: 'SambaDomain', slug: 'reference/sambadomain', translations: { en: 'SambaDomain' } },
								{ label: 'SambaDomainRO (RODC)', slug: 'reference/rodc', translations: { en: 'SambaDomainRO (RODC)' } },
								{ label: "Relation d'approbation (SambaTrust)", slug: 'reference/trust', translations: { en: 'Trust relationship (SambaTrust)' } },
								{ label: 'Sites & sous-réseaux (SambaSite)', slug: 'reference/site', translations: { en: 'Sites & subnets (SambaSite)' } },
							],
						},
						{
							label: "Objets d'annuaire",
							translations: { en: 'Directory objects' },
							items: [
								{ label: "Vue d'ensemble", slug: 'reference/directory', translations: { en: 'Overview' } },
								{ label: 'SambaOrganizationalUnit', slug: 'reference/organizationalunit', translations: { en: 'SambaOrganizationalUnit' } },
								{ label: 'SambaGroup', slug: 'reference/group', translations: { en: 'SambaGroup' } },
								{ label: 'SambaUser', slug: 'reference/user', translations: { en: 'SambaUser' } },
								{ label: 'SambaDNSRecord', slug: 'reference/dnsrecord', translations: { en: 'SambaDNSRecord' } },
								{ label: 'SambaDNSZone', slug: 'reference/dnszone', translations: { en: 'SambaDNSZone' } },
								{ label: 'SambaPasswordPolicy (PSO)', slug: 'reference/passwordpolicy', translations: { en: 'SambaPasswordPolicy (PSO)' } },
								{ label: 'SambaComputer (ODJ)', slug: 'reference/computer', translations: { en: 'SambaComputer (ODJ)' } },
								{ label: 'LAPS (mot de passe admin local)', slug: 'reference/laps', translations: { en: 'LAPS (local admin password)' } },
								{ label: 'SambaGMSA (comptes de service)', slug: 'reference/gmsa', translations: { en: 'SambaGMSA (service accounts)' } },
								{ label: 'SambaServiceAccount (fédération)', slug: 'reference/serviceaccount', translations: { en: 'SambaServiceAccount (federation)' } },
							],
						},
						{
							label: 'Stratégie de groupe (GPO)',
							translations: { en: 'Group Policy (GPO)' },
							items: [
								{ label: 'SambaGroupPolicy', slug: 'reference/grouppolicy', translations: { en: 'SambaGroupPolicy' } },
								{ label: 'Préférences (GPP) et ILT', slug: 'reference/grouppolicy-preferences', translations: { en: 'Preferences (GPP) and ILT' } },
								{ label: 'GPO hors opérateur, adoption et durcissement', slug: 'reference/grouppolicy-adoption', translations: { en: 'Out-of-operator GPO, adoption and hardening' } },
							],
						},
						{
							label: 'Services membres',
							translations: { en: 'Member services' },
							items: [
								{ label: 'SambaFileServer', slug: 'reference/fileserver', translations: { en: 'SambaFileServer' } },
								{ label: 'SambaRadius (RADIUS)', slug: 'reference/radius', translations: { en: 'SambaRadius (RADIUS)' } },
								{ label: 'SambaFederation (adaptateur IdP)', slug: 'reference/federation', translations: { en: 'SambaFederation (IdP adapter)' } },
							],
						},
						{
							label: 'PKI & certificats',
							translations: { en: 'PKI & certificates' },
							items: [
								{ label: 'Enrôlement (SambaCertEnrollment)', slug: 'reference/cert-enrollment', translations: { en: 'Enrollment (SambaCertEnrollment)' } },
								{ label: 'Login par certificat (PKINIT)', slug: 'reference/pkinit', translations: { en: 'Certificate logon (PKINIT)' } },
								{ label: 'SambaTrustedCA', slug: 'reference/trustedca', translations: { en: 'SambaTrustedCA' } },
							],
						},
						{
							label: 'Sauvegarde & restauration',
							translations: { en: 'Backup & restore' },
							items: [
								{ label: 'SambaDomainBackup / SambaDomainRestore', slug: 'reference/backup', translations: { en: 'SambaDomainBackup / SambaDomainRestore' } },
							],
						},
						{
							label: 'Mises à jour Windows',
							translations: { en: 'Windows updates' },
							items: [
								{ label: 'UpdateMirror', slug: 'reference/updatemirror', translations: { en: 'UpdateMirror' } },
								{ label: 'UpdateServer', slug: 'reference/updateserver', translations: { en: 'UpdateServer' } },
								{ label: 'UpdateApproval', slug: 'reference/updateapproval', translations: { en: 'UpdateApproval' } },
								{ label: 'Stockage, OCI & signature', slug: 'reference/updates-storage', translations: { en: 'Storage, OCI & signing' } },
							],
						},
						{ label: 'Activation en volume (ADBA)', slug: 'reference/volume-activation', translations: { en: 'Volume activation (ADBA)' } },
					],
				},
				{
					label: 'Intégration',
					translations: { en: 'Integrations' },
					items: [
						{ label: 'Groupware (Gromox / Grommunio)', slug: 'integration-gromox-grommunio', translations: { en: 'Groupware (Gromox / Grommunio)' } },
						{ label: 'Journaux Windows → SIEM (OpenWEC)', slug: 'observability-siem', translations: { en: 'Windows logs → SIEM (OpenWEC)' } },
						{ label: 'Métriques Prometheus', slug: 'observability-metrics', translations: { en: 'Prometheus metrics' } },
						{ label: 'Kit de schémas (draw.io, Excalidraw)', slug: 'diagram-kit', translations: { en: 'Diagram kit (draw.io, Excalidraw)' } },
					],
				},
				{
					label: 'Décisions (ADR)',
					translations: { en: 'Decisions (ADR)' },
					items: [
						{ label: 'Vue d\'ensemble', slug: 'decisions', translations: { en: 'Overview' } },
						{ label: '0001 — Image DC : NTP signé MS-SNTP', slug: 'decisions/0001-image-dc-mssntp-14757', translations: { en: '0001 — DC image: signed MS-SNTP' } },
						{ label: '0002 — Multi-DC & rôles FSMO', slug: 'decisions/0002-multi-dc', translations: { en: '0002 — Multi-DC & FSMO roles' } },
					],
				},
				{ label: 'Propriété intellectuelle et licences', slug: 'legal', translations: { en: 'Intellectual property and licenses' } },
				],
				components: { Footer: './src/components/Footer.astro', Head: './src/components/Head.astro' },
		}),
	],
});
