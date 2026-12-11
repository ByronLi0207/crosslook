# Replay two diagnosis models on breast biopsy records

A team that builds a screening model compares a one-feature baseline (A) with a three-feature model (B) on the same held-out biopsies. Score 1 when a model calls the diagnosis (malignant or benign) correctly.

The data are the Breast Cancer Wisconsin (Diagnostic) records from the UCI Machine Learning Repository: 569 fine-needle aspirate images, 30 nuclear measurements each, and the confirmed diagnosis. Source: [UCI dataset 17](https://archive.ics.uci.edu/dataset/17/breast+cancer+wisconsin+diagnostic), DOI 10.24432/C5DW2B, licence CC BY 4.0. Downloaded December 11, 2026.
Both models are logistic regressions fit on the first 285 rows. A uses mean radius. B uses worst area, worst smoothness and mean texture, the features named in the description file. The [bundled pairs](../examples/wdbc-pairs.csv) score both on the other 284 rows, in file order. `case_id` is the record ID.

## Replay the bundled pairs

Run from the cloned repository root. The horizon is the number of disagreements in the file. A look every three disagreements gives 11 looks.

```sh
node scripts/demo.mjs --horizon 33 --stride 3 --pairs examples/wdbc-pairs.csv
```

```text
Repeated peeking has a 12.24% false-positive risk. Testing once at the end has a 3.51% risk.
Target 5.00% across 11 scheduled looks through 33 discordant pairs.
                  False positive   Power at q=0.60
Final look only            3.51%           16.95%
Repeated peeking          12.24%           28.49%
Alpha spending             4.13%           15.68%
Anytime-valid              1.11%            4.72%
q is the A-win probability among discordances. Power counts rejection in either direction.
Use --csv > design.csv to save the cutoffs for each look.

Local replay: 284 pairs, 33 discordant, 33 within the plan, 11 scheduled looks reached.
Discordant wins in the file: 4 A, 29 B. Discordant wins within the plan: 4 A, 29 B.
Success rates in the file: A 86.27%, B 95.07%. A minus B: -8.80 percentage points.
Final look only   First rejects in favor of B at discordance 33 (data pair 274, case_id "925277", 4 A wins and 29 B wins)
Repeated peeking  First rejects in favor of B at discordance 6 (data pair 63, case_id "89869", 0 A wins and 6 B wins)
Alpha spending    First rejects in favor of B at discordance 9 (data pair 95, case_id "9013838", 0 A wins and 9 B wins)
Anytime-valid     First rejects in favor of B at discordance 9 (data pair 95, case_id "9013838", 0 A wins and 9 B wins)
Choosing or changing the plan after seeing outcomes makes the replay exploratory.
Use --replay-csv > replay.csv to save the observed looks and cutoffs.
```

## How to read it

The three-feature model was right more often. The models disagreed on 33 of 284 biopsies, and B won 29. Repeated peeking stopped after six straight B wins. Six to zero has a two-sided exact p of 0.031, so a naive check at that look passes 5%. Alpha spending and the anytime-valid rule waited until nine straight B wins. With only 33 disagreements, the design table shows low power for a modest edge (q = 0.60). Here the edge was large, so the rules still crossed early.

## Rebuild the paired CSV

Start in an empty directory with R installed.

```sh
curl -fsSLO "https://archive.ics.uci.edu/static/public/17/breast+cancer+wisconsin+diagnostic.zip"
unzip breast+cancer+wisconsin+diagnostic.zip wdbc.data
Rscript -e 'd <- read.csv("wdbc.data", header = FALSE); d$y <- as.integer(d$V2 == "M")
tr <- d[1:285, ]; te <- d[286:569, ]
fa <- glm(y ~ V3, binomial, tr); fb <- glm(y ~ V26 + V27 + V4, binomial, tr)
a <- as.integer((predict(fa, te) > 0) == te$y); b <- as.integer((predict(fb, te) > 0) == te$y)
write.csv(data.frame(case_id = te$V1, a, b), "wdbc-pairs.csv", row.names = FALSE, quote = FALSE)'
```

R warns that some fitted probabilities are 0 or 1. The output matches the bundled file byte for byte.

## What this case cannot answer

The file order is not the order in which patients were seen, and the horizon came from the file, so the replay is descriptive. The records come from one clinic and were donated in 1995. The replay says nothing about how far apart the models' probabilities are, about cost of a missed cancer versus a false alarm, or about how either model would do on new patients.
