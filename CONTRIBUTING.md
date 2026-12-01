# Contributing

Crosslook uses native JavaScript modules in the browser and Node.js 22 or later.
There are no npm dependencies. Serve the site with `npm start` and run the
checks with `npm test`, `npm run demo`, and `npm run check:release`.

Use small changes with a deterministic example for changes to statistical
behavior. Keep probability and boundary calculations in `docs/engine.mjs`
so the browser and command-line example use the same implementation.
Explain new assumptions, the meaning of any new exported column, and how
you checked a new method.

The repository includes a base R reference fixture. Regenerate it from the
repository root with this command and inspect the diff alongside any changes.

```sh
Rscript --vanilla scripts/generate-reference.R
```

Use synthetic pairs in reproducers and examples. Reports work best when they
include the four design settings, a small input, the observed behavior, and
the expected behavior.
