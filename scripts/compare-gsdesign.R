required_version <- "3.11.0"
if (!requireNamespace("gsDesign", quietly = TRUE) || packageVersion("gsDesign") != required_version) {
  stop("This comparison requires gsDesign 3.11.0. See the isolated setup in the README.", call. = FALSE)
}

compare_plan <- function(horizon, stride) {
  csv <- system2("node", c("scripts/demo.mjs", "--csv", "--horizon", horizon, "--stride", stride), stdout = TRUE)
  if (!is.null(attr(csv, "status"))) stop("Crosslook could not export the audit CSV.")
  audit <- read.csv(text = csv)
  cat(sprintf("Horizon %d, stride %d\n", horizon, stride))

  for (policy in unique(audit$policy)) {
    rows <- audit[audit$policy == policy, ]
    active <- which(!is.na(rows$lower_a_wins))
    # gsBinomialExact requires at least two analyses. Keep an early no-stop
    # analysis when only the final look has a boundary.
    if (length(active) == 1L) active <- c(1L, active)
    looks <- rows$discordances[active]
    lower <- ifelse(is.na(rows$lower_a_wins[active]), -1L, rows$lower_a_wins[active])
    upper <- ifelse(is.na(rows$upper_a_wins[active]), looks + 1L, rows$upper_a_wins[active])
    exact <- gsDesign::gsBinomialExact(
      k = length(looks), n.I = looks, theta = c(0.5, rows$alternative[1L]),
      a = lower, b = upper
    )
    measured <- matrix(0, nrow(rows), 4L)
    measured[active, ] <- cbind(exact$lower$prob + exact$upper$prob,
                                exact$upper$prob[, 2L], exact$lower$prob[, 2L])
    expected <- as.matrix(rows[c("null_first", "alt_first", "alt_first_a", "alt_first_b")])
    if (max(abs(measured - expected)) >= 1e-12) {
      stop(sprintf("gsDesign crossing probabilities differ for %s at horizon %d.", policy, horizon))
    }
    cat(sprintf("%-8s %d looks match, null risk %.8f, power %.8f\n",
                policy, nrow(rows), sum(measured[, 1L]), sum(measured[, 2L])))
  }
}

cat(sprintf("gsDesign %s with Crosslook's inclusive bounds\n", required_version))
compare_plan(10L, 2L)
compare_plan(97L, 7L)
