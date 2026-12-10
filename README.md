# crosslook

Crosslook helps you compare two systems tested on the same cases. It shows how checking results early changes the chance of a false positive, and when each rule would have stopped on a recorded sequence.

## Plan with a case budget

Use Node.js 22 or newer. There are no runtime dependencies, and `npx` fetches the command from GitHub. This example has 40% pilot disagreement, an eight-point accuracy gain, and a budget of 250 paired cases.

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

Run `npx github:ByronLi0207/crosslook plan --help` for options. Add `--csv > design.csv` to export the [per-look cutoffs](docs/method.html#audit-csv) and `--details` to see expected discordances without the case cap.

## Compare the monitoring rules

```sh
npx github:ByronLi0207/crosslook
```

```text
Repeated peeking has a 22.73% false-positive risk. Testing once at the end has a 3.52% risk.
Target 5.00% across 100 scheduled looks through 100 discordant pairs.
                  False positive   Power at q=0.60
Final look only            3.52%           46.21%
Repeated peeking          22.73%           66.96%
Alpha spending             4.92%           42.88%
Anytime-valid              2.76%           23.57%
q is the A-win probability among discordances. Power counts rejection in either direction.
Use --csv > design.csv to save the cutoffs for each look.
```

A pair is discordant when one system scores 1 and the other scores 0. Under no difference, each discordance is equally likely to favor A or B. Power assumes a fixed A-win probability among discordances.

Set the discordance limit with `--horizon`, the spacing between looks with `--stride`, the false-positive target with `--alpha`, and the A-win probability with `--alternative`. Use fractions for probabilities. See [how the rules are calculated](docs/method.html#rules).

## Replay ordered cases

The remaining examples read files from the repository. Clone it and run them from its root, starting with the [crossing example](docs/replay-pairs.csv).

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

### Replay with case IDs

Run from the cloned repository root. The [synthetic inspection cases](examples/inspection-cases.csv) compare two classifiers on the same images. This command shows the first rejections.

```sh
npx github:ByronLi0207/crosslook --horizon 10 --stride 2 --pairs examples/inspection-cases.csv | grep 'First rejects'
```

```text
Repeated peeking  First rejects in favor of A at discordance 6 (data pair 7, case_id "INSP-10427", 6 A wins and 0 B wins)
```

Use `case_id,a,b` or `a,b,case_id` and fill in an ID for every pair. Quote IDs containing commas. The browser accepts the same files. For CSV output, replace the pipe with `--replay-csv > replay.csv`. The last column contains the case ID for each reached look and is blank at unreached looks.

## In the browser

```sh
npm start
```

Open the printed address to inspect the risk curve, load a paired CSV, and export the design or replay. If the port is busy, run `PORT=0 npm start`. The `docs/` folder also works on a static web server. [Risk curve screenshot](assets/crosslook.png).

## Simulate an unpaired A/B plan

Give the planned cumulative observations at each look in a UTF-8 CSV with columns `a_total,b_total`. Both arms need observations at the first look. Counts may stay level but at least one arm must advance at each look. Extra columns are ignored. Quote counts with thousands separators. Use up to 4 MiB, 100 looks, and 1,000,000 observations per arm. The [checkout traffic example](examples/checkout-traffic.csv) models conversion rising from 8% to 10%.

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

## Tests and reference

Run `npm test` to check the engine against a base R fixture and exhaustive short paths. To run the optional smoke test with Google Chrome already installed:

```sh
npm ci
CROSSLOOK_BROWSER_CHANNEL=chrome npm run test:browser
```

See the [guide](docs/guide.md) for walkthroughs and limits. [MIT license](LICENSE).

Developed with AI coding assistants under the author's direction.
