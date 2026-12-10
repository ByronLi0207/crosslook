# crosslook

Shows what repeated looks do to a paired binary experiment. For a planned number of discordant pairs it computes the false-positive risk and the power of four monitoring rules, and it replays a recorded sequence of pairs to show where each rule would have stopped.

A paired binary experiment is one where two systems are scored on the same cases, or one unit gives two yes/no outcomes. Only discordant pairs, where the two disagree, carry information (this is McNemar's test). Testing after every new pair and stopping at the first p < 0.05 does not keep the error rate at 5%.

![The page with the default design: testing after every pair through 100 discordant pairs gives a 22.73% false-positive risk; one final test gives 3.52%.](assets/crosslook.png)

| Rule | What it does |
| --- | --- |
| Repeated peeking | two-sided exact McNemar test at every scheduled look, stopping at the first p-value below the target |
| Final look only | the same test, once, at the planned end |
| Alpha spending | boundaries that spend the error budget linearly over the scheduled looks |
| Anytime-valid | an e-process (a beta mixture of likelihood ratios) that rejects when it reaches 1/alpha |

## Command line

Needs Node.js 22 or newer. There are no dependencies.

```sh
npx github:ByronLi0207/crosslook --horizon 100 --stride 1 --alpha 0.05 --alternative 0.60
```

```text
Target 5.00%; 100 looks through 100 discordances.
                  False positive   Power at q=0.60
Final look only            3.52%           46.21%
Repeated peeking          22.73%           66.96%
Alpha spending             4.92%           42.88%
Anytime-valid              2.76%           23.57%
```

| Option | Meaning | Default |
| --- | --- | --- |
| `--horizon` | planned number of discordant pairs, up to 1000 | 100 |
| `--stride` | discordant pairs between looks | 1 |
| `--alpha` | false-positive target | 0.05 |
| `--alternative` | probability that A wins a discordant pair, used for power | 0.60 |
| `--pairs FILE` | replay a CSV of recorded pairs | a built-in example |
| `--csv`, `--replay-csv` | write the design or the replay as CSV | |

The pairs file has a header `a,b` and one row per case in the order observed, with 1 for a correct or positive outcome and 0 otherwise.

## In the browser

```sh
git clone https://github.com/ByronLi0207/crosslook.git
cd crosslook
npm start
```

Open the address it prints. The page is static, so the `docs/` folder can also be served by any web server. It draws the risk curve, lets you inspect any look, loads a pairs CSV and exports the results.

## Assumptions

- Under the null, each discordant pair is equally likely to favor A or B, whatever came before.
- Power uses one fixed win probability for all discordant pairs.
- The horizon counts discordant pairs. How many total cases that takes depends on how often the two systems agree; `scripts/plan-example.mjs` works through one such plan.
- The rule, the horizon and the look schedule have to be chosen before the data are seen. A replay on data that have already been looked at is descriptive.

## More

- [docs/guide.md](docs/guide.md): walkthroughs, CSV formats and the planning example.
- [docs/method.html](docs/method.html): how each rule is calculated.

## Tests

```sh
npm test
npm ci && npx playwright install chromium && npm run test:browser
```

`npm test` compares the engine with values computed in R (`scripts/generate-reference.R`, and `scripts/compare-gsdesign.R` for the alpha-spending boundaries).

MIT license.

Developed with AI coding assistants under the author's direction.
