# Replay nightly tests on two software branches

A release engineer wants to know how soon nightly tests would flag a difference between the main and stable branches.
Westermo published anonymized test logs from its network equipment. Jobs 219 (main, A) and 222 (stable, B) ran on `system13` with the same test framework revision. [Westermo test results data set](https://github.com/westermo/test-results-dataset/blob/31ca0ab802fd2eecf3455c6622c2c18f5b3fe775/README.md#test-results-data). [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

Match by test ID and parameters in main-run order. Keep tests that completed on both branches. Score a pass as 1 and a failure as 0. The source codes a pass as 0 and a failure as 1.

## Prepare and replay

Use Node.js 22 or later. [Clone Crosslook](../README.md#run-the-comparison) and run these commands from the directory that contains the `crosslook` clone. The ZIP download is 15.1 MB.

```sh
mkdir westermo-replay
cd westermo-replay
source_url=https://raw.githubusercontent.com/westermo/test-results-dataset/31ca0ab802fd2eecf3455c6622c2c18f5b3fe775
curl -fsSL "$source_url/data/test-results.zip" -o test-results.zip
unzip -p test-results.zip test-results.csv | awk -F '\t' '
  BEGIN { print "case_id,a,b" }
  $2 != "system13" || ($12 != 0 && $12 != 1) { next }
  $1 == 219 { key = $9 ":" $11; order[++n] = key; a[key] = ($12 == 0) }
  $1 == 222 { b[$9 ":" $11] = ($12 == 0) }
  END { for (i = 1; i <= n; i++) if ((key = order[i]) in b)
    printf "%s,%d,%d\n", key, a[key], b[key] }
' > westermo-pairs.csv
node ../crosslook/scripts/demo.mjs --horizon 10 --stride 2 --pairs westermo-pairs.csv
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

Local replay: 70 pairs, 7 discordant, 7 within the plan, 3 scheduled looks reached.
Discordant wins in the file: 0 A, 7 B. Discordant wins within the plan: 0 A, 7 B.
Success rates in the file: A 90.00%, B 100.00%. A minus B: -10.00 percentage points.
Final look only   Final look not reached
Repeated peeking  First rejects in favor of B at discordance 6 (data pair 17, case_id "94:p1-9", 0 A wins and 6 B wins)
Alpha spending    No rejection yet
Anytime-valid     No rejection yet
Choosing or changing the plan after seeing outcomes makes the replay exploratory.
Use --replay-csv > replay.csv to save the observed looks and cutoffs.
```

## How to read it

Stable passed all 70 matched tests. Main passed 63. One test had an invalid result on main and was excluded. Repeated peeking flagged stable's lead at the sixth disagreement, test `94` with parameters `p1-9`. Alpha spending and anytime-valid had no crossing. The final-only rule needed ten disagreements, and the file had seven.

The schedule is for this retrospective replay. Tests can fail for a shared reason. The replay cannot show what caused a failure or whether the result would hold on another night or test system.
