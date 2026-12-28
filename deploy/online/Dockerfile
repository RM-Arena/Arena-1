# Use the dedicated, allowlisted build context emitted by scripts/stage_online.py.
FROM rust:1.95-slim-bookworm AS engine
WORKDIR /app
COPY simulation/ simulation/
COPY config/ config/
RUN cargo build --locked --release --manifest-path simulation/Cargo.toml --bin rmuc-sim && strip simulation/target/release/rmuc-sim

FROM python:3.12-slim-bookworm
ENV HOME=/tmp PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PYTHONUTF8=1 RMUC_USER_DATA=/tmp/arena PORT=10000 ARENA_MAX_GAMES=1
WORKDIR /app
COPY requirements.txt .
RUN pip install --disable-pip-version-check --no-cache-dir -r requirements.txt
COPY --from=engine /app/simulation/target/release/rmuc-sim simulation/target/release/rmuc-sim
COPY rmuc_arena/ rmuc_arena/
COPY scripts/ scripts/
COPY examples/2027/gemini4_neon/ examples/2027/gemini4_neon/
COPY examples/2027/claude_opus56_blitz/ examples/2027/claude_opus56_blitz/
COPY examples/2027/gpt63_astra_persistent/ examples/2027/gpt63_astra_persistent/
COPY config/ config/
COPY frontend/dist/ frontend/dist/
COPY LICENSE THIRD_PARTY_NOTICES.md ./
RUN find frontend/dist -name '*.gz' -exec gzip -dk '{}' + && chmod -R a+rX /app
USER 10001:10001
RUN python -c "from rmuc_arena.online_battle import OnlineBattle, bundled_lineup; from rmuc_arena.online import initial_seats; from rmuc_arena.strategy_sources import BUNDLED_TEAMS; assert all(len(bundled_lineup(k)) == 5 for k in BUNDLED_TEAMS); b = OnlineBattle(initial_seats(), duration=1); assert b.step()['tick'] == 1; b.close()"
EXPOSE 10000
CMD ["python","-m","rmuc_arena.online_server"]
