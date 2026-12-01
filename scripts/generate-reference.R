#!/usr/bin/env Rscript

# Reproduce the checked-in oracle with base R from the repository root.
# Rscript --vanilla scripts/generate-reference.R [output.csv]
args <- commandArgs(trailingOnly = TRUE)
output <- if (length(args)) args[[1]] else "test/fixtures/r-reference.csv"
tolerance <- 2e-14

# Advance between scheduled looks by convolving surviving mass with the
# binomial distribution of the intervening discordance signs.
advance <- function(survivors, increment, win_rate) {
  probabilities <- dbinom(0:increment, increment, win_rate)
  next_mass <- numeric(length(survivors) + increment)
  for (wins in 0:increment) {
    states <- seq_along(survivors) + wins
    next_mass[states] <- next_mass[states] + survivors * probabilities[wins + 1]
  }
  next_mass
}

spending_rejections <- function(null_mass, n, remaining_budget) {
  outer_counts <- 0:floor(n / 2)
  shell_mass <- null_mass[outer_counts + 1] +
    ifelse(outer_counts == n - outer_counts, 0, null_mass[n - outer_counts + 1])
  affordable <- outer_counts[cumsum(shell_mass) <= remaining_budget + tolerance]
  if (!length(affordable)) return(rep(FALSE, n + 1))
  pmin(0:n, n:0) <= max(affordable)
}

audit_reference <- function(horizon, stride, alpha, alternative, policy) {
  steps <- seq_len(horizon)
  looks <- sort(unique(c(steps[steps %% stride == 0], horizon)))
  null_mass <- 1
  alt_mass <- 1
  null_total <- 0
  alt_total <- 0
  previous <- 0

  rows <- vector("list", length(looks))
  for (i in seq_along(looks)) {
    n <- looks[i]
    null_mass <- advance(null_mass, n - previous, 0.5)
    alt_mass <- advance(alt_mass, n - previous, alternative)
    previous <- n

    wins <- 0:n
    smaller_count <- pmin(wins, n - wins)
    p <- pmin(1, 2 * pbinom(smaller_count, n, 0.5))
    log_e <- n * log(2) + lbeta(1 + wins, 1 + n - wins)
    reject <- switch(policy,
      fixed = n == horizon & p <= alpha + tolerance,
      naive = p <= alpha + tolerance,
      spending = spending_rejections(null_mass, n, alpha * n / horizon - null_total),
      anytime = log_e >= -log(alpha) - tolerance
    )
    edge <- if (any(reject)) max(smaller_count[reject]) else NA_integer_
    null_first <- sum(null_mass[reject])
    alt_first <- sum(alt_mass[reject])
    null_total <- null_total + null_first
    alt_total <- alt_total + alt_first
    null_mass[reject] <- 0
    alt_mass[reject] <- 0

    rows[[i]] <- data.frame(
      kind = "audit", horizon, stride, alpha, alternative, policy, n,
      aWins = NA_real_, pValue = NA_real_, logE = NA_real_,
      lower = edge, upper = n - edge,
      nullFirst = null_first, nullCumulative = null_total,
      altFirst = alt_first, altCumulative = alt_total
    )
  }
  do.call(rbind, rows)
}

# Includes the discordances (1, 7) in Fagerland et al. (2013), Tables 1 and 6.
points <- data.frame(
  n = c(0, 5, 5, 8, 8, 21, 64, 100, 1000, 1000),
  aWins = c(0, 5, 2, 1, 7, 10, 18, 60, 0, 470)
)
point_rows <- data.frame(
  kind = "point", horizon = NA_real_, stride = NA_real_, alpha = NA_real_,
  alternative = NA_real_, policy = NA_character_, n = points$n,
  aWins = points$aWins,
  pValue = mapply(function(n, wins) {
    if (n == 0) 1 else binom.test(wins, n, p = 0.5)$p.value
  }, points$n, points$aWins),
  logE = with(points, n * log(2) + lbeta(aWins + 1, n - aWins + 1)),
  lower = NA_real_, upper = NA_real_, nullFirst = NA_real_,
  nullCumulative = NA_real_, altFirst = NA_real_, altCumulative = NA_real_
)

settings <- data.frame(
  horizon = c(5, 7, 23, 80, 100, 257, 1000),
  stride = c(1, 1, 5, 11, 1, 64, 333),
  alpha = c(0.1875, 0.0625, 0.10, 0.01, 0.05, 0.025, 0.01),
  alternative = c(0.70, 0.50, 0.35, 0.65, 0.60, 0.55, 0.54)
)
policies <- c("fixed", "naive", "spending", "anytime")
audit_rows <- lapply(seq_len(nrow(settings)), function(i) {
  do.call(rbind, lapply(policies, function(policy) {
    do.call(audit_reference, c(as.list(settings[i, ]), list(policy = policy)))
  }))
})
reference <- do.call(rbind, c(list(point_rows), audit_rows))

# Explicit precision preserves small tail probabilities in the text fixture.
format_column <- function(column) {
  value <- if (is.numeric(column)) sprintf("%.17g", column) else column
  value[is.na(column)] <- ""
  value
}
encoded <- lapply(reference, format_column)
writeLines(c(paste(names(reference), collapse = ","), do.call(paste, c(encoded, sep = ","))), output)
cat(sprintf("Wrote %d independent base R reference rows to %s\n", nrow(reference), output))
