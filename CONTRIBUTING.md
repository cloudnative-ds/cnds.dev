# Contributing to cnds.dev

Thanks for helping improve the CNDS documentation.

## Developer Certificate of Origin (DCO)

All commits must be signed off (`git commit -s`) to certify the
[DCO](https://developercertificate.org/). See [DCO](DCO). PRs with unsigned commits are not merged.

## Editing the docs

- Documentation lives in `src/content/docs/`: **French at the root**, **English under `en/`**.
  Keep both in step — when you change a page, update its translation.
- The landing page is `src/pages/index.astro` (and `src/pages/en/`).
- Follow the existing product, factual tone (think Kubernetes / CloudNativePG docs): state what
  things do, avoid rationale dumps and decision-record prose in user pages.

## Build locally

```sh
npm ci                 # Node >= 22.23.4 (see .nvmrc)
npm run dev            # http://localhost:4321
npm run build          # static site into ./dist
```

Open a PR from a branch off `main`; a maintainer reviews it. Merges to `main` deploy to
https://cnds.dev automatically.

## License

By contributing, you agree your contributions are licensed under the Apache License 2.0.
