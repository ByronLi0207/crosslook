# crosslook

Shows what repeated looks do to a paired binary experiment. For a planned number of discordant pairs it computes the false-positive risk and the power of four monitoring rules, and it replays a recorded sequence of pairs to show where each rule would have stopped.

A paired binary experiment is one where two systems are scored on the same cases, or one unit gives two yes/no outcomes. Only discordant pairs, where the two disagree, carry information (this is McNemar's test). Testing after every new discordance and stopping at the first p ≤ 0.05 can raise the false-positive rate above 5%.

![The default design has a 22.73% false-positive risk when testing at each discordance through 100 discordances, and 3.52% with one final test.](assets/crosslook.png)

| Rule | What it does |
| --- | --- |
| Repeated peeking | two-sided exact McNemar test at every scheduled look, stopping at the first p-value at or below the target |
| Final look only | the same test, once, at the planned end |
| Alpha spending | boundaries that spend the error budget linearly over the scheduled looks |
| Anytime-valid | an e-process (a beta mixture of likelihood ratios) that rejects when it reaches 1/alpha |

## Command line

Needs Node.js 22 or newer. The CLI has no runtime dependencies.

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
q is the A-win probability among discordances. Power includes rejection in either direction, and rules can have different attained false-positive rates.
Synthetic replay: 120 input pairs, 100 discordant, 100 monitored, 100 scheduled looks reached.
Full-file A/B wins: 50 A, 50 B. Monitored A/B wins: 50 A, 50 B.
Final look only   No rejection at observed looks
Repeated peeking  First rejects at discordance 6 (data pair 8)
Alpha spending    No rejection at observed looks
Anytime-valid     No rejection at observed looks
```

| Option | Meaning | Default |
| --- | --- | --- |
| `--horizon` | planned number of discordant pairs, up to 1000 | 100 |
| `--stride` | discordant pairs between looks | 1 |
| `--alpha` | false-positive target | 0.05 |
| `--alternative` | probability that A wins a discordant pair, used for power | 0.60 |
| `--pairs FILE` | replay a CSV of recorded pairs | a built-in example |
| `--csv`, `--replay-csv` | write the design or the replay as CSV | |

Use a UTF-8 pairs file with only the `a,b` columns in that order, up to 100,000 rows and 4 MiB. Header case and surrounding spaces are ignored. Keep one row per case in the order observed, with 1 for a correct or positive outcome and 0 otherwise.

## In the browser

```sh
git clone https://github.com/ByronLi0207/crosslook.git
cd crosslook
npm start
```

Open the address it prints. If the default port is busy, run `PORT=0 npm start` to choose an available port. The page is static, so the `docs/` folder can also be served by any web server. It draws the risk curve, lets you inspect any look, loads a pairs CSV and exports the results.

## Unpaired A/B simulation

For a binary metric such as conversion, give the planned cumulative observations at each look in a UTF-8 CSV with columns `a_total,b_total`. Header case, surrounding spaces and extra columns are ignored. Keep each record on one line and quote counts with thousands separators.

Both arms need positive counts at the first look. Repeat the previous count when an arm adds no observations. Counts cannot decrease, and at least one arm must advance at each look. Use files up to 4 MiB with at most 100 looks and 1,000,000 observations per arm.

Run the [checkout traffic example](examples/checkout-traffic.csv) from the cloned repository root.

```sh
npx github:ByronLi0207/crosslook unpaired examples/checkout-traffic.csv --baseline 0.08 --variant 0.10 --seed 42
```

```text
Simulated unpaired A/B: 20,000 trials per scenario, seed 42.
4 looks through 3,700 A and 3,100 B observations.
Target 5.00%. Null A=B=8.00%; alternative A=8.00%, B=10.00%.
Rule              False positive             Power (95% Monte Carlo intervals for both)
Final look only   5.11% [4.81%, 5.42%]       81.57% [81.02%, 82.10%]
Repeated peeking  12.42% [11.97%, 12.88%]    85.49% [84.99%, 85.97%]
Alpha spending    3.58% [3.33%, 3.85%]       70.38% [69.74%, 71.01%]
Anytime-valid     1.33% [1.18%, 1.50%]       59.99% [59.31%, 60.67%]
```

Set the rates and look schedule before seeing outcomes. The simulation assumes independent outcomes and stable arm rates. The z-based rules use a normal approximation. Linear Bonferroni spending allocates alpha by each look's share of new traffic. The [two-sided block e-process](https://doi.org/10.1016/j.jspi.2023.106116) can stop at completed looks. The intervals reflect Monte Carlo error.

## Assumptions

- Under the null, each discordant pair is equally likely to favor A or B, whatever came before.
- Power uses one fixed win probability for all discordant pairs.
- The horizon counts discordant pairs. How many total cases that takes depends on how often the two systems agree; `scripts/plan-example.mjs` works through one such plan.
- The rule, the horizon and the look schedule have to be chosen before the data are seen. A replay on data that have already been looked at is descriptive.

## More

- [docs/guide.md](docs/guide.md): walkthroughs, CSV formats and the planning example.
- [docs/method.html](docs/method.html): how each rule is calculated.

## Tests

Run the Node tests from the cloned repository root. They compare the engine against a checked-in base R reference fixture.

```sh
npm test
```

For the optional browser tests with Google Chrome already installed:

```sh
npm ci
CROSSLOOK_BROWSER_CHANNEL=chrome npm run test:browser
```

MIT license.

Developed with AI coding assistants under the author's direction.
