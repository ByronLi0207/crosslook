if (!requireNamespace("gsDesign", quietly = TRUE)) {
  stop("Install the gsDesign R package to run this comparison.", call. = FALSE)
}

csv <- system2("node", c("scripts/demo.mjs", "--csv", "--horizon", "10", "--stride", "2"), stdout = TRUE)
if (!is.null(attr(csv, "status"))) stop("Crosslook could not export the audit CSV.")
audit <- read.csv(text = csv)

cat(sprintf("gsDesign %s with Crosslook's inclusive bounds\n", packageVersion("gsDesign")))
for (policy in unique(audit$policy)) {
  rows <- audit[audit$policy == policy, ]
  looks <- rows$discordances
  # Bounds outside the possible count range encode a look without rejection.
  lower <- ifelse(is.na(rows$lower_a_wins), -1L, rows$lower_a_wins)
  upper <- ifelse(is.na(rows$upper_a_wins), looks + 1L, rows$upper_a_wins)
  exact <- gsDesign::gsBinomialExact(
    k = length(looks), n.I = looks, theta = c(0.5, rows$alternative[1L]),
    a = lower, b = upper
  )
  first <- exact$lower$prob + exact$upper$prob
  stopifnot(all(abs(first[, 1L] - rows$null_first) < 1e-12))
  stopifnot(all(abs(first[, 2L] - rows$alt_first) < 1e-12))
  cat(sprintf("%-8s %d looks match, null risk %.8f, power %.8f\n",
              policy, length(looks), sum(first[, 1L]), sum(first[, 2L])))
}
