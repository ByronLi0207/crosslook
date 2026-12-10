# Crosslook guide

Compare monitoring rules, plan a case budget, replay paired cases, or simulate an unpaired A/B test.

## Quick start

The demo is a static site with no remote assets or services. For local use, clone or unpack the repository and run the following from its root with Node.js 22 or later.

```sh
npm start
```

Open the printed address to inspect the risk curve, load a paired CSV, and export the design or replay. If the port is busy, run `PORT=0 npm start`. The `docs/` folder also works on a static web server. [Risk curve screenshot](../assets/crosslook.png).

Port 4173 is the default. You can set `PORT` to a specific port. The links to sections of the method page use the default port. [Open the local preview](http://127.0.0.1:4173/) · [Read the method in the local preview](http://127.0.0.1:4173/method.html).

The page opens with a default design and a synthetic replay. Change the horizon, look stride, target error rate, or alternative A-win rate. Use Inspect look or enter a scheduled discordance count to compare cumulative null risk and power through that look. The table shows two-sided power and its A-favoring and B-favoring components.

## Replay ordered cases

The remaining examples read files from the repository. Clone it and run them from its root, starting with the [crossing example](replay-pairs.csv).

```sh
git clone https://github.com/ByronLi0207/crosslook.git
cd crosslook
npx github:ByronLi0207/crosslook --horizon 10 --stride 2 --pairs docs/replay-pairs.csv
```

```text
Repeated peeking has a 4.30% false-positive risk. Testing once at the end has a 2.15% risk.
Target 5.00% across 5 scheduled looks through 10 discordant pairs.
                  False positive   Power at q=0.60
Final look only            2.15%            4.80%
Repeated peeking           4.30%            7.59%
Alpha spending             2.34%            5.10%
Anytime-valid              0.78%            1.75%
q is the A-win probability among discordances. Power counts rejection in either direction.
Use --csv > design.csv to save the cutoffs for each look.

Local replay: 14 pairs, 12 discordant, 10 within the plan, 5 scheduled looks reached.
Discordant wins in the file: 8 A, 4 B. Discordant wins within the plan: 6 A, 4 B.
Final look only   No rejection at observed looks
Repeated peeking  First rejects in favor of A at discordance 6 (data pair 7, 6 A wins and 0 B wins)
Alpha spending    No rejection at observed looks
Anytime-valid     No rejection at observed looks
Choosing or changing the plan after seeing outcomes makes the replay exploratory.
Use --replay-csv > replay.csv to save the observed looks and cutoffs.
```

Use a UTF-8 CSV with `a,b` in that order and an optional `case_id` column. Keep one row per case in observation order and score each outcome as 0 or 1. The limit is 100,000 rows and 4 MiB. A data-pair number starts at one and skips blank lines.

Use `--example` for the built-in replay. `--replay-csv` exits with status 1 unless you select exactly one source with `--pairs FILE` or `--example`. Choose one CSV output per run.

Prespecify the case order, rejection rule and look schedule. The synthetic example uses 14 ordered cases and a 5% target, with a look every two discordances through a 10-discordance replay window. Score classifiers A and B on the same known label for each case. Use 1 for a correct prediction and 0 for an incorrect one. The table gives example predictions consistent with four rows of the bundled CSV.

| Data pair | Known label | A predicts | B predicts | CSV row |
|---:|---|---|---|---|
| 1 | Cat | Cat | Cat | `1,1` |
| 2 | Cat | Cat | Dog | `1,0` |
| 8 | Dog | Cat | Dog | `0,1` |
| 12 | Cat | Dog | Dog | `0,0` |

Keep concordant rows so the replay can map a first rejection back to the original case. In the browser, select Load crossing example to replace the current plan, pending edits, and replay. Undo example restores them. [Open the local crossing example controls](http://127.0.0.1:4173/#crossing-example-button) · [Crossing example CSV](replay-pairs.csv).

```sh
npm run demo -- --horizon 10 --stride 2 --pairs docs/replay-pairs.csv
```

Repeated peeking first rejects in favor of A at discordance 6, data pair 7, with six discordances favoring A. A monitor following that rule would stop there. The other three rules reach the end of the 10-discordance window without rejecting. The remaining looks in the window are retrospective for repeated peeking. Among discordances, the window has six A wins and four B wins. The full file has eight A wins and four B wins.

## Replay with case IDs

Run from the cloned repository root. The [synthetic inspection cases](../examples/inspection-cases.csv) compare two classifiers on the same images. This command shows the first rejections.

```sh
npx github:ByronLi0207/crosslook --horizon 10 --stride 2 --pairs examples/inspection-cases.csv | grep 'First rejects'
```

```text
Repeated peeking  First rejects in favor of A at discordance 6 (data pair 7, case_id "INSP-10427", 6 A wins and 0 B wins)
```

Use `case_id,a,b` or `a,b,case_id` and fill in an ID for every pair. Quote IDs containing commas. The browser accepts the same files. For CSV output, replace the pipe with `--replay-csv > replay.csv`. The last column contains the case ID for each reached look and is blank at unreached looks.

## Plan with a case budget

Use Node.js 22 or newer. There are no runtime dependencies, and `npx` fetches the command from GitHub.
This example has 40% pilot disagreement, an eight-point accuracy gain, and a budget of 250 paired cases.

```sh
npx github:ByronLi0207/crosslook plan --pilot-discordance 0.4 --paired-lift 0.08 --case-cap 250
```

```text
Chance of reaching 100 discordant pairs within 250 cases: 52.40%.
Pilot disagreement 40.00%. Accuracy change for A minus B: 8.00 percentage points.
The false-positive target is 5.00% across 100 scheduled looks through the horizon.
Rule              False positive   Fits target   Power at horizon   Power by case cap
Final look only            3.52%           Yes             46.21%              24.21%
Repeated peeking          22.73%            No             66.96%              65.87%
Alpha spending             4.92%           Yes             42.88%              41.18%
Anytime-valid              2.76%           Yes             23.57%              22.69%
Use --csv > design.csv to save the cutoffs for each look.
```

Of the rules within the 5% target, alpha spending has the highest power by 250 cases. Final-only testing has the highest power if all 100 discordant pairs are available. The plan assumes independent cases and a steady disagreement rate that is independent of which system wins each disagreement.

Run `npx github:ByronLi0207/crosslook plan --help` for options. Add `--csv > design.csv` to export the [per-look cutoffs](http://127.0.0.1:4173/method.html#audit-csv) and `--details` to see expected discordances without the case cap.

For a total-case cap, suppose independent cases are discordant 40% of the time and their discordance indicators are independent of the sequence of discordant signs. With a cap of 20 total cases, the chance of reaching a horizon of 10 discordances is 24.47%. For a final-only 5% test and a 60% A-win rate among discordances, power is 4.80% through 10 discordances and 1.18% by the total-case cap. For a multi-look choice, use the same 40% pilot discordance with a target paired lift of eight percentage points. This implies `q = 0.60`. Run the worked calculation from the repository root.

```sh
npm run demo -- plan --pilot-discordance 0.4 --paired-lift 0.08 --case-cap 250
```

The example reaches 100 discordances within 250 cases with 52.40% probability. It assumes that discordance indicators are independent of the sequence of discordant signs. Repeated peeking exceeds the 5% false-positive target at 22.73%. Among the qualifying rules, final-only testing has the highest power at the horizon and alpha spending has the highest power with the case cap. The case-cap calculation weights each first-crossing probability by the chance of reaching its look. Add `--details` for expected discordances without the case cap. [Planning examples](http://127.0.0.1:4173/method.html#planning).

| Qualifying rule | Null risk | Horizon power | Expected discordances without case cap | Power by 250 cases |
|---|---:|---:|---:|---:|
| Final look only | 3.52% | 46.21% | 100.00 | 24.21% |
| Alpha spending | 4.92% | 42.88% | 83.01 | 41.18% |
| Anytime-valid | 2.76% | 23.57% | 88.67 | 22.69% |

Use `--pilot-discordance` for the fraction of matched cases that are discordant, `--paired-lift` for the signed A-minus-B accuracy difference, and `--case-cap` for the total number of cases you can collect. Set `--horizon`, `--stride`, and `--alpha` before inspecting outcomes. With 35% pilot discordance and a seven-point lift, `q = 0.60`. The following schedule reaches 100 discordances by 320 cases with 92.95% probability. Alpha spending has 44.75% capped power, the highest among the rules within the 5% ceiling.

```sh
npm run demo -- plan --pilot-discordance 0.35 --paired-lift 0.07 \
  --case-cap 320 --horizon 100 --stride 5 --alpha 0.05
```

Run `npm run demo -- plan --help` for accepted ranges and defaults. Use `--csv` to export the design boundaries and look-by-look results. Run the script directly to save just the CSV data.

```sh
node scripts/demo.mjs plan --pilot-discordance 0.35 --paired-lift 0.07 \
  --case-cap 320 --horizon 100 --stride 5 --alpha 0.05 --csv > design.csv
```

The final row for each policy gives its `fits_ceiling` flag through the full plan. [Design CSV columns](http://127.0.0.1:4173/method.html#audit-csv).

## Compare the monitoring rules

A pair is discordant when one system scores 1 and the other scores 0. Under no difference, each discordance is equally likely to favor A or B. Power assumes a fixed A-win probability among discordances.

Set the discordance limit with `--horizon`, the spacing between looks with `--stride`, the false-positive target with `--alpha`, and the A-win probability with `--alternative`. Use fractions for probabilities. See [how the rules are calculated](http://127.0.0.1:4173/method.html#rules).

To run the default numerical example from the repository root:

```sh
npm run demo
```

All four rules share a nominal 5% input. Repeated peeking applies it at every look. The rules attain different overall false-positive rates, so the power column compares the rules as configured.

| Policy | False-positive probability | Power at a 60% A-win rate |
|---|---:|---:|
| Final look only | 3.52% | 46.21% |
| Repeated peeking | 22.73% | 66.96% |
| Linear alpha spending | 4.92% | 42.88% |
| Anytime-valid e-process | 2.76% | 23.57% |

Run `npm run demo -- --example` to replay the built-in sequence. Repeated peeking first rejects on discordance 6, corresponding to pair 8. The other rules never reject on this replay.

Use `--details` with the paired design to see why an A-win or B-win probability rounded to 0 or 1.

## Work with your own pairs

Import a UTF-8 CSV with `a,b` in that order, and one pair per row in observation order. You can add `case_id` before `a` or after `b`. With this column, give every pair an ID. Keep leading zeros and quote IDs that contain commas. Header case and surrounding spaces are ignored. Remove unrelated columns before importing. The bundled four-row file includes all four outcomes. [Four-row example CSV](example-pairs.csv).

A discordance is a pair where A and B differ. Concordances remain in the original pair count. A look happens after a scheduled number of discordant pairs, and the horizon is always a scheduled look. The CLI summary gives discordant win counts and the first rejection by rule. The browser also shows the ordinary fixed-look p-value and e-value at each observed look, with inclusive cutoffs at first rejections. Both show the case ID at each first rejection when available, alongside the one-based data-pair index, which skips blank lines. CSV validation errors use physical file line numbers. If the file ends early, only observed looks receive replay statistics. Design choices made after seeing outcomes make the replay exploratory.

Replay the bundled four-row file from the repository root. Alpha and the alternative A-win probability are fractions.

```sh
npm run demo -- --horizon 2 --stride 1 --alpha 0.05 --alternative 0.6 --pairs docs/example-pairs.csv
```

At horizon 2 and stride 1, the two discordances reach both scheduled looks, including the final look. All four rules report no rejection.

Use the same file with a longer plan to see an incomplete replay.

```sh
npm run demo -- --horizon 6 --stride 5 --pairs docs/example-pairs.csv
```

The scheduled looks are at discordances 5 and 6. With two discordances in the file, the summary reports zero scheduled looks reached, the final-only rule reports `Final look not reached`, and the sequential rules report `No scheduled looks observed`.

Pass `--pairs` followed by a local filename to replay your own ordered cases. Run `npm run demo -- --help` for options.

## Export a design or a replay

Download design CSV exports one row per rule and scheduled look. Generate the default design in a terminal with `node scripts/demo.mjs --csv > design.csv`. [CSV columns](http://127.0.0.1:4173/method.html#audit-csv).

Download replay CSV adds the observed statistics to the applied schedule and cutoffs. If the input has `case_id`, the replay CSV adds that column with the ID of the pair that reached each look. Unreached looks have a blank ID. Export the crossing example from the terminal with this command.

```sh
node scripts/demo.mjs --replay-csv --horizon 10 --stride 2 --pairs docs/replay-pairs.csv > replay.csv
```

Use one export flag per CLI invocation. You can also export from the command fetched by `npx`.

```sh
npx github:ByronLi0207/crosslook --csv > design.csv
npx github:ByronLi0207/crosslook --example --replay-csv > replay.csv
```

## Simulate an unpaired A/B plan

Give the planned cumulative observations at each look in a UTF-8 CSV with columns `a_total,b_total`. Both arms need observations at the first look. Counts may stay level but at least one arm must advance at each look. Extra columns are ignored. Quote counts with thousands separators. Use up to 4 MiB, 100 looks, and 1,000,000 observations per arm. The [checkout traffic example](../examples/checkout-traffic.csv) models conversion rising from 8% to 10%.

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

Set the rates and look schedule before collecting outcomes. The simulation assumes independent outcomes and stable arm rates. The z-based rules use a normal approximation. See the [two-sided block e-process](https://doi.org/10.1016/j.jspi.2023.106116).

Set `--trials` to change the number of simulations per scenario and `--alpha` to change the false-positive target. Run `npx github:ByronLi0207/crosslook unpaired --help` for options.

## Rules and assumptions

- Final only and repeated peeking. Both use the two-sided conditional exact McNemar test. Repeated peeking applies the ordinary threshold at every scheduled look.
- Linear alpha spending. The engine selects symmetric boundaries while keeping the cumulative null probability at or below the proportion of the budget allocated through each look. The plan fixes both the horizon and the look schedule.
- Anytime-valid e-process. A uniform beta mixture of Bernoulli likelihood ratios starts at 1 and rejects at an e-value of at least `1 / alpha`. The comparison chart samples it on the same look schedule.

The null requires the A/B sign of each discordance to be fair conditional on the preceding history. The alternative uses independent signs with a constant A-win probability among discordances. This probability is distinct from the marginal success rate or absolute lift. The tool covers one matched endpoint with two-sided rules, a horizon of up to 1,000 discordances, and up to 100,000 input rows and 4 MiB per browser import. The browser accepts alpha values from 1% through 20%. Design inputs should be fixed before examining data. For the paired rules, independent-arm tests, clustered dependence, unblinded reordering, missing pair outcomes, and multiplicity across endpoints require other methods. [Calculation details](method.html).

## Validation

Run the Node checks with Node.js 22 or later.

```sh
npm test
```

For the optional browser checks, install the development dependency and use an existing Google Chrome installation.

```sh
npm ci
CROSSLOOK_BROWSER_CHANNEL=chrome npm run test:browser
```

`npm test` runs an exhaustive short-path check and tests boundaries, replay, CSV, and numerical results. The checked-in base R fixture uses `binom.test`, `pbinom`, `lbeta`, and an independently written survivor convolution for seven configurations. One test reproduces the two-sided exact p-value of 0.0703 (rounded) from Fagerland et al.'s worked example. [Primary paper](https://doi.org/10.1186/1471-2288-13-91).

GitHub Actions runs the unit tests on Node 22 and 24, checks the installed CLI on Node 22, and runs one Chromium job for the web app and CSV workflow. The same workflow can run Firefox or WebKit when started manually. The app, CLI, and Node tests have no npm runtime dependencies. R is needed only to regenerate the fixture.

## Related tools

| Tool | What it covers | Crosslook's scope |
|---|---|---|
| gsDesign 3.11.0 | [Binomial crossing with supplied boundaries](https://github.com/keaven/gsDesign/blob/v3.11.0/man/gsBinomialExact.Rd) and [group-sequential design](https://github.com/keaven/gsDesign/blob/v3.11.0/man/gsDesign.Rd) in R | Preset two-sided rules, a chart, and matched-pair replay. General clinical designs and arbitrary boundaries are outside scope. |
| sequential-analysis 0.1.0 | [Sequential sign tests with paired input and other sequential procedures](https://pypi.org/project/sequential-analysis/0.1.0/#methods) in Python | A dependency-free browser comparison with exact null path counts and cutoff comparisons, rounded probability outputs, and per-look export for this paired binary model. |
| @elastic/statistics 0.0.4 | [Fixed-look exact, mid-p, and asymptotic McNemar tests](https://unpkg.com/@elastic/statistics%400.0.4/README.md) | Order-preserving replay and optional-stopping audits. Mid-p and asymptotic variants are outside scope. |
