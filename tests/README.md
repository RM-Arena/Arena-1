# Regression strategies

Arena-1 ships three 2027 teams under `examples/2027/`. Regression tests also use the `examples/` directory from [Arena-1 commit 4303d7c](https://github.com/RM-Arena/Arena-1/tree/4303d7ca38957019420b38e4b9d2d4dee6718121/examples). This snapshot keeps test inputs independent of updates to the online strategy library.

From the root of a full clone, extract the snapshot once, then run the tests.

```sh
mkdir -p .arena_data/strategy-tests/fixtures/arena1-4303d7c
git archive 4303d7ca38957019420b38e4b9d2d4dee6718121 examples | tar -xf - -C .arena_data/strategy-tests/fixtures/arena1-4303d7c
uv run --locked python -m unittest discover -s tests
```

For a shallow clone, first run `git fetch --depth=1 https://github.com/RM-Arena/Arena-1.git 4303d7ca38957019420b38e4b9d2d4dee6718121`. Existing checkouts with the same fixtures still work. To use a different location, set `ARENA_STRATEGIES_SOURCE` to the directory containing `fixtures/`.

Tests set `RMUC_TEST_STRATEGIES` to the extracted examples. To check historical generators manually, set this variable to the same path. Normal application launches use the three bundled teams. Generators default to `build/strategy-repository/strategies` or the supplied `RMUC_STRATEGY_OUTPUT`. Submit new strategies to [Arena-Strategies](https://github.com/RM-Arena/Arena-Strategies).
