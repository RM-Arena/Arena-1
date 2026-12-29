<p align="center">
  <img src="assets/branding/arena-1.png" width="230" alt="Arena-1" />
</p>

<p align="center"><a href="README.md">简体中文</a> · <strong>English</strong></p>

<p align="center"><strong>How does the same robot team play under different commanders?</strong></p>

<p align="center">
  <a href="https://arena-1-match.sergiudm.chatgpt.site/"><strong>Play online</strong></a> ·
  <a href="https://github.com/RM-Arena/Arena-1/releases/latest">Download the desktop app</a> ·
  <a href="https://rm-arena.github.io/Arena-1/">Docs</a> ·
  <a href="https://www.bilibili.com/video/BV1112KzfEph/">1.0 video on Bilibili</a> ·
  <a href="https://rm-arena.github.io/Arena-1/demo">Match highlights</a> ·
  <a href="https://github.com/RM-Arena/Arena-Strategies">Strategies</a> ·
  <a href="#wechat-group">WeChat group</a>
</p>

**Arena-1** is a robot battle simulator based on the RoboMaster University Championship (RMUC). Pilot an Infantry robot as your team fights for the high ground, write a Python strategy for the whole team, or let a model read the battlefield, assign tasks, and control the robots directly.

<p align="center">
  <a href="https://rm-arena.github.io/Arena-1/demo"><img src="docs/media/current/opening.webp" width="100%" alt="Red drones strike the blue outpost as both teams fight for the central high ground and Red 4 flanks the blue base" /></a>
</p>

**A 26.7-second rush.** Red's Blitz strategy sends drones to destroy the outpost, then flanks the blue base with Infantry 4. Blue runs Astra Persistent. Both sides use strategies written before the match, with no model calls during play. [Watch the rush](https://rm-arena.github.io/Arena-1/demo)

**Game language**　Select **EN** in the top-right corner to play in English or **中文** to switch back. The app remembers your choice on this device. Most linked guides are in Chinese.

## Where to start

| I want to… | First steps |
| --- | --- |
| Play with friends | [Open the online lobby](https://arena-1-match.sergiudm.chatgpt.site/), create a room, and share the invitation link or six-character room code. Leave your seat unclaimed to spectate. |
| Watch AI teams or pilot a robot | [Download the desktop app](https://github.com/RM-Arena/Arena-1/releases/latest), open **RM Battle**, and start with the default strategies. Press **P** to choose a ground robot. |
| Let a model command a team | In **RM Battle**, select RMUC 2027 and open [LLM Commander](site/guide/commanders.md) for either team. |
| Train a coding agent | Create a workspace in **Training** and give the agent `AGENT_TASK.md`. It can practice, review replays, revise its code, and submit a strategy for competition. |
| Connect my own controller | [Run the asynchronous combat example](site/guide/combat.md) to receive observations and send actions from Python coroutines or separate processes. |

> **[Arena-1 v1.0.0](docs/releases/v1.0.0.md)** includes three teams for the 2027 season and five ways to put models in control. Scripted matches need no API key. The macOS build requires Apple Silicon and macOS 13 or later. For Intel Macs or macOS 12, use [v0.8.1](https://github.com/RM-Arena/Arena-1/releases/tag/v0.8.1).

## Six ways to command a team

Each side can use a different controller. To measure the impact of live model decisions, put a model in charge of Red and run the original Astra strategy on Blue. Then swap sides and repeat with the same robot lineup and random seed.

| Mode | Who makes decisions? | Who controls the robots? |
| --- | --- | --- |
| Scripted | A person or coding agent writes, tests, and submits a strategy before the match. | A Python program responds to battlefield observations during play. |
| Single | One model assigns tasks to Infantry 3 and 4 and Sentry 7. | Astra handles movement, aiming, resupply, and other actions for the whole team. |
| Dual | A strategic model sets objectives. A tactical model adapts assignments as the battle unfolds. | Astra executes orders at 10 Hz. |
| Real-time | One model sees everything visible to the team. | The model directly controls movement, aiming, firing, and flight across all five positions. |
| Multi-agent | Five model sessions have separate views and memories. They coordinate through team messages. | Each session controls one robot. |
| Hybrid | A strategic model sets objectives. A real-time model directly controls selected robots in positions 3, 4, and 7. | Scripts handle the remaining positions and take over when direct commands expire. |

![Dual-mode replay showing five robot assignments across the top and the strategy, tactics, and effective times on the right](docs/media/commanders/dual.jpg)

At **10.9 seconds**, Red's strategic model changes the objective to retaking the outpost. At **14.1 seconds**, the tactical model acts on the revised plan. It sends 4 to retake the outpost, 3 to support the front line, and 7 to hold the high ground. Open **Command** on the right and select a past decision to jump to the moment it took effect.

All five model modes run in **trusted local RMUC 2027 standard matches** and do not affect Elo. They use Astra's robot lineup. Cloud APIs receive battlefield summaries or tactical images and may incur charges. Start with a low per-match call limit. [Choose models, set a budget, and review decisions](site/guide/commanders.md)

## Quick start

### Run the desktop app from source

Install Python, uv, Node.js, Bun, and Rust. See the [development guide](site/guide/development.md) for platform requirements and installation help.

```sh
git clone https://github.com/RM-Arena/Arena-1.git
cd Arena-1
python scripts/project.py setup
python scripts/project.py desktop
```

If you're already in the repository root, start with the `setup` command. To use a browser instead, run `python scripts/project.py run` and open [127.0.0.1:8765](http://127.0.0.1:8765/).

![Match setup with Gemini 4 Neon on Red and Blitz on Blue, with independent commander settings for each team](docs/media/commanders/lobby.jpg)

### Run a match without an API key

These commands run two built-in strategies for 10 seconds and verify the replay by reapplying the recorded actions frame by frame. Choose a new output filename for each run and use it in both commands. **Only use `--trusted-local` with code you trust.** It runs with your local user permissions.

```sh
uv run --locked python -m rmuc_arena match --trusted-local --duration 10 --output replays/first.json
uv run --locked python -m rmuc_arena replay verify replays/first.json
```

### Put a model in command

In the desktop app, open **RM Battle → RMUC 2027 → LLM Commander**. Choose **Dual** to configure separate strategic and tactical models. Enter an API key in the app, launch it from a terminal with `OPENAI_API_KEY` set, or connect to a local model server.

**Want a practice round first?** Choose **Real-time**, **Multi-agent**, or **Hybrid**, then set the practice duration and call limit. The model plays a separate match against the built-in Astra team and reviews it before the main match. Enable **Keep memory** to save lessons locally across matches. Practice and memory are off by default. Practice and review use additional model calls. [Practice and cross-match memory](site/guide/commanders.md)

This example pairs Sol and Luna on Red against the original Astra on Blue. **It makes paid API calls**, with a maximum of two strategic calls and eight tactical calls.

```sh
uv run --locked python -m rmuc_arena combat --trusted-local --duration 20 \
  --red-commander --strategy-model gpt-6.2-sol --model gpt-6-luna \
  --strategy-max-calls 2 --max-calls 8 --blue gpt63_astra_persistent \
  --output replays/dual.json
```

[Model commanders](site/guide/commanders.md) · [Custom combat API](site/guide/combat.md) · [Batch evaluation and reinforcement learning](site/guide/cli.md)

## The arena and online play

A standard match lasts up to seven minutes and ends early if a base falls. When time runs out, the first tiebreaker is Control in the 2027 5v5 format and remaining base HP in the 2026 6v6 format. [Compare seasons](site/guide/seasons.md) · [Illustrated 2027 rules](site/guide/rules-2027.md)

| Online rooms | First-person controls |
| --- | --- |
| ![Red uses a team strategy while Blue selects a separate strategy card for each robot](docs/media/current/room.jpg) | ![Piloting Sentry 7 with a lock on the blue base armor](docs/media/current/pilot.jpg) |
| The online lobby uses the 2027 rules. Hosts can select a team strategy or individual robot cards for each side. A strategy takes over if a pilot disconnects. | Move with **WASD**, aim with the mouse, and left-click to fire. Press **P** and choose **Exit piloting** or, in online play, **Return control to strategy**. |

Room codes work only on the service that issued them. Everyone must use the same [online lobby](https://arena-1-match.sergiudm.chatgpt.site/) or [self-hosted server](docs/ONLINE.md). Online recordings are saved locally as WebM files. The desktop app also supports MP4 recording. Even if you skip video recording, you can switch camera angles in **Replays** after a desktop match. [Recording and replays](site/guide/replays.md)

## Strategy development

The desktop app starts with **Gemini 4 Neon** on Red and **Claude Opus 5.6 · Blitz** on Blue. All three built-in teams can play offline.

| Strategy source | What to watch for | Technical notes |
| --- | --- | --- |
| [Gemini 4 Neon](examples/2027/gemini4_neon) | Four drones attack the outpost while two Infantry robots take the high ground and pressure the opposing Sentry. | [Routes and validation](docs/NEON_2027.md) |
| [Claude Opus 5.6 · Blitz](examples/2027/claude_opus56_blitz) | Blitz focuses fire on the base. If the opponent contests the high ground, Blitz activates the power rune and eliminates the Sentry before advancing. | [Rush tactics and comparisons](docs/BLITZ_2027.md) |
| [GPT63 · Astra Persistent](examples/2027/gpt63_astra_persistent) | Three drones support ground units capturing objectives. The team keeps defenders back to buy time for the Heavy to complete assembly. | [Tactics and side-swap tests](docs/ASTRA_2027.md) |

Submit new strategies and updates to [Arena-Strategies](https://github.com/RM-Arena/Arena-Strategies). The main repository keeps the three built-in team strategies. [Write your first strategy](site/guide/strategies.md) · [Compile robot models](models/robots/README.md) · [Robot inspection](docs/ROBOT_INSPECTION_2027.md)

## WeChat group

Scan the code in WeChat to join the **RM-Arena** group, find teammates, share strategies, and discuss replays. The code is valid through January 5. Click the image for the full-size version.

<p align="center">
  <a href="docs/media/rm-arena-wechat.jpg"><img src="docs/media/rm-arena-wechat.jpg" width="322" alt="QR code for the RM-Arena WeChat group" /></a>
</p>

## Documentation and feedback

[Documentation index](docs/README.md) · [FAQ](site/guide/faq.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [Earlier video on Bilibili](https://www.bilibili.com/video/BV1rJJD6cEfG/)

Report bugs in [GitHub Issues](https://github.com/RM-Arena/Arena-1/issues). Include the version, season, control mode, and when the problem occurred. Check replays and logs for personal information and tactical details before sharing them.

**For non-commercial learning and education only. Commercial use is prohibited.** See the [license](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md). This independent project does not represent the competition organizers or trademark owners.
