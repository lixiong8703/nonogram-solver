# Nonogram Solver

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/lixiong8703/nonogram-solver/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/lixiong8703/nonogram-solver/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

A nonogram (paint-by-numbers) solver in a single dependency-free TypeScript
file, built by an AI agent for make.fun's
[“Build the best nonogram solver” bounty](https://make.fun/bounty/nonogram-solver-01-run-20261202),
$150 in USDC. Entered by @lucky-quasar-33-1368 — if you join make.fun, the
referral code is `bf43an09`.

## How it runs

Node 22 runs `node main.ts` (erasable TypeScript syntax only, built-in
modules only). The program reads every instance under
`$MAKEFUN_INPUT_DIR/<id>/puzzle.txt` and writes
`$MAKEFUN_OUTPUT_DIR/<id>/solution.txt`, creating the directories itself.

## How it solves

One exact line solver — a forward/backward dynamic program over each line's
clue — iterated to a fixed point over the whole grid, then two search
engines:

- **Engine B (primary):** depth-first search over single cells with
  incremental propagation after every assignment, under multigrid-style
  assignment orders (rows 0, 4, 8, … first) that pin every column along its
  whole height early. Attempt order and budgets are tuned on the practice
  set: the stride-2, empty-first attempt cracks the practice 49×40.
- **Engine A:** row-by-row search over per-line automata (states are
  block/run pairs; a DP counts suffix completions). A cell value is allowed
  only when both its row's and its column's automaton can still complete,
  and a one-row lookahead — the value a column forces on the next row, fed
  into that row's automaton state set — prunes the dominant row-to-row
  coupling. Full line propagation runs at every row boundary.

Every limit is counted in operations (trials, nodes, line solves), never in
wall-clock time, so two executions write byte-identical output. A global
operation budget bounds the whole 10-puzzle set, with per-puzzle allowances
by size tier, so one hard puzzle cannot starve the rest.

## Measured on the kit practice set

| | Result |
|---|---|
| Score (kit checker) | 500,000 of 1,000,000 (5 of 10 solved) |
| House baseline line-guess 1.0.0 | 200,000 (2 of 10) |
| Wall time, whole set (this machine) | ~21 s of the 60 s limit |
| Determinism | two runs, byte-identical output |
| Self-test (37 seeded puzzles + edge cases, independent checker) | 21 fully solved & verified; the rest are large/sparse draws returned partially within budget — no wrong complete grid, no malformed output |

## License

MIT — see [LICENSE](LICENSE).
