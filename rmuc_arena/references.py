"""Whether a development task shows its agent existing strategies, and the task text for each choice.

A visible task carries read-only copies in ``reference/`` and may practise against them. A hidden task carries
none, and its instructions ask for an independent design. The choice is part of the task, not of the match:
both kinds are practised, submitted and ranked the same way.
"""
import json
from pathlib import Path
import shutil

from .paths import data_path
from .showcase import load_profile, load_showcase
from .strategy_names import canonical_key
from .strategy_sources import BUNDLED_TEAMS, bundled_manifests

VISIBILITY = ("visible", "hidden")
DEFAULT_VISIBILITY = "hidden"
DIRECTORY = "reference"


def available(season, mode, robot=None, library=None):
    """Public strategies of the season that suit a development mode, by key.

    A season with bundled whole teams shows exactly those, so every machine hands out the same material. Other
    seasons, and adaptive tasks for one model, fall back to the published strategy library. Local submissions
    belong to other participants and never become reference material.
    """
    if mode != "adaptive":
        teams = _matching((path / "manifest.json" for path in BUNDLED_TEAMS.values()), season, mode, robot)
        if teams:
            return teams
    if library is None:
        from .strategy_library import StrategyLibrary
        library = StrategyLibrary(data_path(".arena_data/strategy-library"), enabled=False)
    return _matching([*bundled_manifests(), *sorted(library.paths())], season, mode, robot)


def _matching(manifests, season, mode, robot):
    from .submissions import load_submission, manifest_season
    found = {}
    for manifest_path in manifests:
        path = manifest_path.parent
        try:
            manifest, _ = load_submission(path)
        except (ValueError, OSError, KeyError, json.JSONDecodeError):
            continue
        if manifest.get("api_version") != 3 or manifest_season(manifest) != season:
            continue
        suits = (manifest["mode"] == "adaptive" and manifest["robot"] == robot) if mode == "adaptive" else \
            manifest["mode"] in ("team", "squad", "distributed")
        if suits:
            found.setdefault(canonical_key(path.name), path)
    return found


def describe(key, path):
    """The public description of one strategy, as recorded in the task."""
    profile, showcase = load_profile(path, bundled=True), load_showcase(path) or {}
    manifest = json.loads((Path(path) / "manifest.json").read_text(encoding="utf-8"))
    return {"key": key, "title": profile.get("display_name") or showcase.get("title") or key,
            "model": profile["agent"].get("model"), "mode": manifest["mode"], "version": manifest["version"],
            "tagline": showcase.get("tagline")}


def describe_all(season, mode, robot=None, library=None):
    return [describe(key, path) for key, path in available(season, mode, robot, library).items()]


def record(visibility, season, mode, robot=None, library=None):
    """The choice as stored with a task, plus the strategies to copy into it."""
    if visibility not in VISIBILITY:
        raise ValueError(f"references must be one of {', '.join(VISIBILITY)}")
    if visibility == "hidden":
        return {"visibility": visibility, "strategies": []}, {}
    sources = available(season, mode, robot, library)
    if not sources:
        raise ValueError(f"没有可用的 {season} 参考策略。先在策略库点「检查更新」，或把参考策略设为不可见。")
    return {"visibility": visibility, "strategies": [describe(key, path) for key, path in sources.items()]}, sources


def copy_into(workspace, sources):
    """Freeze the listed strategies into the workspace: code, manifest and presentation only."""
    for key, source in sources.items():
        manifest = json.loads((source / "manifest.json").read_text(encoding="utf-8"))
        target = Path(workspace) / DIRECTORY / key
        target.mkdir(parents=True)
        for name in sorted({"manifest.json", "profile.json", "showcase.json", *manifest["entries"].values()}):
            if (source / name).is_file():
                shutil.copyfile(source / name, target / name)


def of(metadata):
    """The choice recorded in a task; tasks from before the option carried no strategies."""
    return metadata.get("references") or {"visibility": DEFAULT_VISIBILITY, "strategies": []}


def _cell(value):
    return " ".join(str(value or "—").split()).replace("|", "/")


_MODES = {"zh": {"team": "全队统筹", "squad": "单机组队", "distributed": "多机协同", "adaptive": "自由适配"},
          "en": {"team": "team", "squad": "squad", "distributed": "distributed", "adaptive": "adaptive"}}


def instructions(lang, references, files):
    """The reference-strategy section of a task: one of two different instructions."""
    zh = lang == "zh"
    if references["visibility"] == "hidden":
        return ("""## 参考策略：不可见

本任务要求你独立设计策略，工作区不提供任何现成策略。

- 不要查找、打开或搜索已有策略的源码、战术卡和战术说明。这包括本机 Arena-1 目录里的 `examples/`、`submissions/`、其他 `workspaces/`、策略库缓存和各策略的说明文档，也包括线上的 Arena-Strategies 仓库。
- 设计依据只有本工作区的手册、`arena.json`、`sdk.py`，以及你自己的练习结果和回放。
- 练习对手 `baseline` 可以照常使用，但只能通过对局结果和回放了解它。
""" if zh else """## Reference strategies: hidden

This task asks for your own independent design. The workspace contains no existing strategies.

- Do not look for, open or search for the source, tactics cards or write-ups of existing strategies. That covers `examples/`, `submissions/`, other `workspaces/`, the strategy-library cache and the strategy documents of the local Arena-1 directory, as well as the online Arena-Strategies repository.
- Design only from this workspace's guide, `arena.json` and `sdk.py`, and from your own practice results and replays.
- You may still practise against `baseline`, but learn about it only through match results and replays.
""")
    rows = "\n".join(f"| `{DIRECTORY}/{s['key']}/` | {_cell(s['title'])} | {_cell(s['model'])} | {_MODES[lang][s['mode']]} | {_cell(s['tagline'])} |"
                     for s in references["strategies"])
    example = references["strategies"][0]["key"]
    return (f"""## 参考策略：可见

`{DIRECTORY}/` 里有 {len(references['strategies'])} 份现成策略，包含完整源码和战术卡 `showcase.json`。你可以阅读、借鉴和改写它们。

| 目录 | 策略 | 模型 | 控制方式 | 打法 |
| --- | --- | --- | --- | --- |
{rows}

- 比赛环境里没有 `{DIRECTORY}/`，要用的代码必须写进 {files}。
- 参考策略的型号、阵容可能和你的不同，借用路线和动作前先核对硬件。
- 可以拿它们练习：`python3 -B arena.py test --opponent {example}`。对手使用它自己的阵容。
- `{DIRECTORY}/` 受保护，不要修改。能看的只有这里列出的策略，其他参赛者的代码仍然不能看。
- `showcase.json` 要写你自己的打法和模型名，不要沿用参考策略的。
""" if zh else f"""## Reference strategies: visible

`{DIRECTORY}/` holds {len(references['strategies'])} existing strategies with full source and their `showcase.json` tactics cards. You may read, borrow from and rewrite them.

| Directory | Strategy | Model | Control | Play |
| --- | --- | --- | --- | --- |
{rows}

- `{DIRECTORY}/` does not exist in the match environment; any code you use must be written into {files}.
- Reference strategies may use other models and lineups. Check the hardware before borrowing routes or actions.
- You can practise against them: `python3 -B arena.py test --opponent {example}`. The opponent plays its own lineup.
- `{DIRECTORY}/` is protected; do not modify it. Only the strategies listed here are open to you; other participants' code remains off limits.
- Describe your own play and your own model name in `showcase.json`; do not carry over a reference strategy's.
""")


def model_name_instructions(lang):
    """Every agent signs its entry: the pre-match presentation introduces the team by this name."""
    return """## 填写你的模型名

在 `showcase.json` 的 `generated_by.model` 里写你自己的模型名和版本，例如 `"generated_by": {"model": "你的模型名 版本"}`。赛前展示会用这个名字介绍你的队伍，策略库也会显示它。

- 写驱动你的模型，不要写工具名（如 Claude Code、Codex、Cursor）、策略名或示例里的占位文字。
- 不确定具体版本时，只写你能确定的部分，不要猜。最多 64 个字符。
- 没有填写模型名不能提交。
""" if lang == "zh" else """## Sign with your model name

Put your own model name and version in `generated_by.model` of `showcase.json`, for example `"generated_by": {"model": "Your Model Version"}`. The pre-match presentation introduces your team by this name, and the strategy gallery shows it too.

- Name the model that drives you, not a tool (such as Claude Code, Codex or Cursor), a strategy, or the placeholder from the example.
- If you are unsure of the exact version, write only what you know; do not guess. At most 64 characters.
- Submissions without a model name are refused.
"""
