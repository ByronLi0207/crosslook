# crosslook

Crosslook helps you compare two systems tested on the same cases. It shows how checking results early changes the chance of a false positive, and when each rule would have stopped on a recorded sequence.

[Open the calculator](https://byronli0207.github.io/crosslook/).

![The default design has a 22.73% false-positive risk when testing at each discordance through 100 discordances, and 3.52% with one final test.](assets/crosslook.png)

## Run the comparison

Use Node.js 22 or newer. There are no runtime dependencies, and `npx` fetches the command from GitHub.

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

A pair is discordant when one system succeeds and the other fails. A look is a check after a scheduled number of these pairs. In the power calculation, `q` is the assumed chance that A is the system that succeeds in a discordant pair. [How to read the comparison](docs/guide.md#compare-the-monitoring-rules).

Run the `npx` example above from an empty directory. Run the table commands from the root of a clone.

```sh
git clone https://github.com/ByronLi0207/crosslook.git
cd crosslook
```

## More commands

| Task | Command | Guide |
| --- | --- | --- |
| Open the browser preview | `npm start` | [Quick start](docs/guide.md#quick-start) |
| Plan with a case budget | `node scripts/demo.mjs plan --pilot-discordance 0.4 --paired-lift 0.08 --case-cap 250` | [Plan a budget](docs/guide.md#plan-with-a-case-budget) |
| Replay cases with IDs | `node scripts/demo.mjs --horizon 10 --stride 2 --pairs examples/inspection-cases.csv` | [Replay with case IDs](docs/guide.md#replay-with-case-ids) |
| Save the observed looks | `node scripts/demo.mjs --example --replay-csv > replay.csv` | [Export a replay](docs/guide.md#export-a-design-or-a-replay) |
| Replay NOAA water levels | `node scripts/demo.mjs --horizon 493 --stride 25 --pairs examples/battery-pairs.csv` | [The Battery case](docs/case-battery.md) |

The [usage guide](docs/guide.md) has full commands and example output.

[Review vision errors by line and shift](docs/guide.md#review-vision-errors-by-line-and-shift) for a handoff with counts and part IDs, [check monthly limits](docs/guide.md#check-monthly-vision-limits), [check coverage against the shift schedule](docs/guide.md#check-coverage-against-the-shift-schedule), or [reconcile work orders](docs/guide.md#reconcile-work-orders-by-production-date).

See [input formats](docs/guide.md#work-with-your-own-pairs) and [limits](docs/guide.md#rules-and-assumptions).

## Tests and reference

Run `npm test` to check the engine against a base R fixture and exhaustive short paths.
See [Validation](docs/guide.md#validation) for the optional browser test.

[MIT license](LICENSE).

Developed with AI coding assistants under the author's direction.
