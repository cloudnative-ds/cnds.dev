# cnds.dev — CNDS documentation site

> **Disclaimer:** CNDS is an independent, community-driven project, not affiliated with or
> endorsed by Microsoft or the Samba Team. See [NOTICE](NOTICE.md).

The source of **[cnds.dev](https://cnds.dev)** — the landing page and documentation for
[CNDS](https://github.com/cloudnative-ds/cnds) (Cloud Native Directory Services). Built with
[Astro](https://astro.build) + [Starlight](https://starlight.astro.build), bilingual (English
and French), and deployed to GitHub Pages.

## Structure

- `src/pages/` — the marketing landing page (`index.astro`, and `en/`).
- `src/content/docs/` — the documentation. French at the root, English under `en/`.
- `src/assets/`, `public/` — logos, icons, screenshots. `public/CNAME` pins the `cnds.dev` domain.
- `astro.config.mjs` — Starlight config: sidebar, i18n (fr root + en), versions, `site: https://cnds.dev`.

The docs are **self-contained** here (plain Starlight markdown); there is no build-time
dependency on the operator repository.

## Develop

> Requires Node ≥ 22.23.4 (see `.nvmrc`).

```sh
npm ci
npm run dev        # local preview at http://localhost:4321
npm run build      # static site into ./dist
npm run preview    # serve the built site
```

## Deploy

Pushing to `main` triggers [`.github/workflows/pages.yml`](.github/workflows/pages.yml): it
builds the site and publishes it to GitHub Pages, served at **https://cnds.dev** (custom domain
via `public/CNAME`; point the `cnds.dev` DNS at GitHub Pages).

## Contributing

Edit the markdown under `src/content/docs/` (keep the French root and `en/` in step). All
commits require a [DCO](DCO) sign-off. See [CONTRIBUTING](CONTRIBUTING.md).

## License

Apache License 2.0 — see [LICENSE](LICENSE) and [NOTICE](NOTICE.md).
