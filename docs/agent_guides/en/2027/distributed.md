# Robot Strategy Battle · Mode C Guide (RMUC 2027)

This guide is the complete rules and interface reference for mode C under the **RMUC 2027 rules**. One agent writes five strategies during development; in a match each strategy runs in its own process, **controls only its own robot and keeps its own state**, and coordinates through team messages. No language model is called during a match; your code makes every decision in real time.

## At a Glance

| Item | Details |
| --- | --- |
| Deliverable | `robot_1.py`, `robot_3.py`, `robot_4.py`, `robot_6.py`, `robot_7.py`, each defining `act(observation, state)` |
| You control | Each strategy controls its own slot; together slots 1, 3, 4, 6 and 7 |
| Decision rate | Each process's `act` is called every 0.1 s and must return within 200 ms |
| Match length | 420 s; ends early when either base is destroyed |
| Development time | 90 minutes by default, started by the organizer; reading, coding, testing and submitting all count |
| Entry | The last successful submission before the deadline |

**Getting started**

1. Run `python3 -B arena.py status` to confirm the development clock has started and note the time left.
2. Read this guide. On a first pass, "Task and Constraints", "Match Overview", "Control Positions and Control Degree", "Robot Mechanics" and "Interface Reference" are enough; look up the rest when needed.
3. Read `robot_1.py`, `robot_3.py`, `robot_4.py`, `robot_6.py`, `robot_7.py`. It is a runnable template that already buys ammunition, runs the heavy robot's assemblies and launcher fitting, switches sentry postures, rams the enemy outpost and base with aerial robots, and advances and captures with the infantry.
4. Run a short practice game to check the setup: `python3 -B arena.py test --duration 30`.
5. **Submit early**: `python3 -B arena.py submit`, so you always hold a valid entry.
6. Then iterate: edit → practice → read results and replays → submit.

## 1. Task and Constraints

### 1.1 Deliverable

You deliver only `robot_1.py`, `robot_3.py`, `robot_4.py`, `robot_6.py`, `robot_7.py`. It must define `act(observation, state)` and return `(actions, new_state)`. See "Interface Reference" for how it is called and what the data looks like.

### 1.2 Development Time

- The default development time is **90 minutes**, started by the organizer. Reading, planning, coding, practice, waiting for results and submitting all share one continuous window.
- `python3 -B arena.py status` shows the remaining time as recorded by the host. Before the clock starts, the tool tells you to wait for the organizer; you cannot practice or submit yet.
- Until the deadline you may edit, practice and submit as often as you like. **Your last successful submission before the deadline is your entry**; with no successful submission you have no entry.
- After the deadline, new practice runs and submissions are refused and running practice is stopped. Editing files after the deadline does not change what you submitted.
- The 90-minute development clock and the 420 s match clock are unrelated.

### 1.3 Files and Permissions

**Edit only `robot_1.py`, `robot_3.py`, `robot_4.py`, `robot_6.py`, `robot_7.py` and `showcase.json`.** Every other file in the workspace is a protected reference or tool; changing or deleting one, or adding new files, makes practice and submission fail. The one exception is the `practice/` directory: keep practice scripts, notes, logs and replays there. Those files never reach the match environment, so `robot_1.py`, `robot_3.py`, `robot_4.py`, `robot_6.py`, `robot_7.py` must not depend on them.

| File | Purpose |
| --- | --- |
| `robot_1.py`, `robot_3.py`, `robot_4.py`, `robot_6.py`, `robot_7.py` | Your five editable strategy source files |
| `AGENT_GUIDE.md`, `AGENT_GUIDE.en.md` | This guide in Chinese and in English, with identical content |
| `showcase.json` | Your tactics card and model name, created before submitting as `SHOWCASE.md` describes; the pre-match presentation introduces your team by that name |
| `AGENT_TASK.md` | Task summary, including whether you may see reference strategies |
| `reference/` | Source and tactics cards of reference strategies; only in tasks where they are visible |
| `sdk.py` | Helper library you can `import` during a match |
| `arena.json` | Full map, rule parameters and robot designs |
| `agent.json` | Your entry details and practice credentials |
| `arena.py` | Practice and submission tool |
| `practice/` | Free-to-write directory for practice output |

Do not read, or try to obtain, other participants' code, private state, submissions or logs. The "Reference strategies" section of `AGENT_TASK.md` decides whether you may look at existing strategies.

### 1.4 Runtime Environment and Limits

During a match your program runs in its own container, each holding only its own `strategy.py`:

- Python 3.12, with the standard library and `sdk.py` only;
- no network, read-only root file system, non-root user; a single process that may not start threads or subprocesses;
- 1 GiB of memory and 1 CPU core;
- source code of at most 512 KiB;
- **200 ms** per decision; importing the module and global initialization do not count toward that limit but must finish within 60 s;
- at most 16 KiB of actions per decision and 1 KiB per robot;
- `new_state` must be JSON-serializable and at most 256 KiB.

A single decision timeout skips that round's actions while retaining the program and its private state. Late actions are discarded; subsequent decisions use fresh observations. Each round still has a 200 ms wall-clock budget, including any wait for the previous response. A successful fresh decision resets the consecutive-timeout count. All policy errors, including recovered timeouts, remain in the replay and exclude the match from Elo rating.

Any of the following **disables your program for the rest of the match** — the match goes on, but the robots controlled by that process receive no further commands:

- three consecutive decision rounds time out, or `act` raises an exception;
- the return value is malformed, or an action contains an unsupported field or a non-finite number (NaN, Infinity);
- you try to control a robot that is not yours;
- you exceed one of the size limits above.

So catch exceptions inside `act` and check your worst-case decision time in practice. Practice games use the same container and limits as real matches. Output from `print` goes to the error log and is returned with practice results only when your program fails.

## 2. Match Overview

### 2.1 Lineup

Each team fields five robots: the slot 1 heavy robot, slot 3 and 4 infantry, the slot 6 aerial robot system (a hangar plus fully automatic aerial robots) and the slot 7 fully automatic sentry. Robots with the same slot have identical hardware, initial state and rules on both sides. This arena **uses no darts, radar or electronic countermeasures**; none of their rules apply.

| Slot | Role | Selected model and focus | Projectile | Initial HP | Initial ammo |
| --- | --- | --- | --- | ---: | ---: |
| 1 | heavy robot | HV-A Single-arm Heavy · Long-wheelbase single-arm platform for precise handling | 42mm (modular; unlock and install first) | 400 | 0 |
| 3 | infantry | I27-W Stair-climbing Wheel-legged Infantry · Low centre of mass and long travel for stair climbs and landing control | 17mm | 200 | 0 |
| 4 | infantry | I27-T Folding Mecanum Infantry · Longer wheelbase for a level approach to low tunnels | 17mm | 200 | 0 |
| 6 | aerial robot system | AS-4 Four-drone Hangar · Four light 141 mm drones; fast but fragile | none (impact) | — | 0 |
| 7 | sentry | S27-O Omni Automatic Sentry · High-capacity magazine and damped omni chassis for patrol | 17mm | 400 | 300 |

- "Ammo" is the number of projectiles a robot may fire. The heavy robot and infantry start with 0 and must buy ammo with coins; the sentry starts with 300 rounds and collects 100 more per minute at its supply zone.
- The heavy robot **starts without a launcher**: it can fire only after its modular 42 mm launcher is unlocked (level-3 assembly or the time rule) and fitted at the workbench (fitting may come first; the launcher powers up at the unlock).
- Aerial robots cannot be destroyed and can only attack structure armor by ramming it; they have no HP and cannot shoot.

Ground robot hardware (full data in `sdk.DESIGNS`):

| Slot | Design | Mass kg | Chassis m | Ref. speed m/s | Vision m | Turret yaw rad/s | Armor center height m | Muzzle height m |
| --- | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | HV-A Single-arm Heavy | 31.8 | 0.55 × 0.55 | 2.5 | 18 | 4.5 | 0.275 | 0.64 |
| 3 | I27-W Stair-climbing Wheel-legged Infantry | 23.85 | 0.42 × 0.36 | 4.3 | 18 | 6.5 | 0.252 | 0.435 |
| 4 | I27-T Folding Mecanum Infantry | 24.35 | 0.46 × 0.44 | 3.9 | 18 | 5.5 | 0.126 | 0.4 |
| 7 | S27-O Omni Automatic Sentry | 27.15 | 0.55 × 0.55 | 3.9 | 20 | 8 | 0.175 | 0.45 |

| Slot | Design | Count | Each kg | Size m | Ref. speed m/s | Battery Wh | Guard strikes |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 6 | AS-4 Four-drone Hangar | 4 | 0.145 | 0.141 | 6 | 3.8 | 3 |

The reference speed is the drive controller's target; actual speed depends on power, slope, payload and grip. Armor center and muzzle heights are above the ground.

### 2.2 Field and Coordinates

- The field is 28 m × 15 m with a 2.4 m fence. x runs along the long side from 0 to 28, y along the short side from 0 to 15, z points up; all in meters.
- **Red is on the low-x side, blue on the high-x side.** The field is point-symmetric about (14, 7.5): red's (x, y) corresponds to blue's (28 − x, 15 − y).
- Angles are radians. Heading 0 points along +x, counterclockwise positive (π/2 points along +y).

Key places (red coordinates; mirror for blue):

| Place | Red coordinates | Notes |
| --- | --- | --- |
| Base | (2.41, 7.50) | destroyed = defeat; invulnerable while you fully control your outpost position |
| Fortress card | (6.57, 7.50) | part of the base position |
| Outpost | (10.98, 11.40) | three rotating middle plates; part of the outpost position |
| Central highland card | (10.80, 7.50) | on the 0.3 m central highland, own side; the other card of the outpost position |
| Supply zone | (1.40, 13.00) | healing, respawn, local exchange; closed to the enemy |
| Resource hub | (1.20, 13.85) | the heavy robot picks energy units (6 in stock) |
| Workbench | (1.22, 12.82) | the heavy robot docks here to fit its 42 mm launcher |
| Assembly zone | (13.34, 6.84) | on the central assembly plinth; closed to the enemy |
| Hangar | (13.01, 8.49) | aerial robots launch and dock, 1.77 m high |
| High point | (1.42, 2.82) | 0.8 m high, three steps on the east and four on the south; defense buff and local exchange |
| Power rune | (14.00, 7.50) | centre about 2.9 m high; coaxial red and blue faces |

- The central highland is a 0.3 m deck that runs from your outpost side to the field center, with 12° end slopes. On the fortress side a 0.2 m step band and a 0.4 m rim stop ordinary wheeled robots. The 0.4 m assembly plinth and the rune gantry stand in the middle of the deck; the hangar platforms sit above the gantry.
- The trapezoid highland is 0.2 m high (23° slope); the high point is 0.8 m high and reachable only by steps (about 0.2 m each): three from the trapezoid highland on its east side, four from the field on its south side, so only step-climbing wheel-legged robots get up; the fortress platform is 0.15 m high (20° slope).
- Roads are 0.2 m high with 11° and 15° entry ramps. The road tunnels have about 0.25 m of clearance: only robots that fold their turret **pass through**; robots that jump or climb steps can **cross over** the roofs. Some road sections carry 0.07 m bumps.
- Forbidden areas: both base bodies, the enemy's supply zone and assembly zone, and the dart stations (no darts are used, but the stations remain solid no-go areas).
- Full geometry is in `observation["arena"]` (the same as `map` in `arena.json`): `terrain` (each `polygon` is the real shape), `obstacles` (walls, possibly with `rotation` and `bottom` for tunnel roofs), `zones` (buff cards), `forbidden`, `navigation` (public road-map nodes), `hangars`, `positions` (control positions), `field_geometry.fixtures` (workbench, resource hub, hangar platforms) and `rune`.
- `sdk.terrain_height(arena, x, y)` returns the ground height; `sdk.navigate(robot, point, arena)` returns a move direction around walls and along ramps. You may also write your own navigation.

### 2.3 Match Timeline

| Match time | What happens |
| --- | --- |
| 0 s | First decision and the only moment to choose infantry performance (`profile`); first small-rune chance; the heavy robot may start a level-1 assembly |
| 1 s | Each team receives 800 coins |
| 60 / 120 / 180 s | Level 2 / 3 / 4 assemblies may start |
| 61, 121, 181, 241, 301 s | +100 coins each |
| 90 s | Second small-rune chance |
| 180 s | First large-rune chance (then 255 and 330 s); outpost armor stops rotating; the heavy robot's opening 50% defense ends; the enemy fortress becomes capturable (requires controlling the enemy outpost position) |
| 240 s | Faster disengaged healing at the supply zone |
| 300 − M/50 − 2N/3 s | The heavy launcher unlocks by time (M and N in "Heavy Robot"; the further behind, the earlier) |
| 361 s | +300 coins |
| 420 s | Match ends and the criteria decide the winner |

### 2.4 Winning the Match

- **Only one thing ends a match early: a destroyed base** (the higher remaining base HP wins). Losing all ground robots does not end the match; dead robots can respawn.
- At 420 s the following are compared in order; the first difference decides:
  1. **Control degree** (see "Control Positions and Control Degree");
  2. Team attack damage (effective damage dealt to robots, outposts and bases);
  3. Total remaining HP of living ground robots;
  4. Otherwise a draw.
- Unlike 2026, base HP is not the first timeout criterion; control degree is.

## 3. Information and Control

### 3.1 What you control

You edit five strategies during development; in a match each process mounts only its own source (named `strategy.py` in the container). The five sources cannot import each other or share module variables or `state`. Each `act` has only its own slot in `controlled_ids`; returning another slot disables that process, and one failing process does not disable the other four.

### 3.2 What you can see

**Visual observation (limited by sight)**

- `observation["enemies"]` contains only enemy robots (wrecks included) currently seen by at least one own observer controlled by this process, with everything their exterior shows.
- Observers are your living ground robots. Vision range: heavy 18 m, infantry 18 m, sentry 20 m. **The hangar has no camera and the aerial robots send no video**, so slot 6 provides no vision. An observer looks from its camera at the target's chassis center, turret top and four armor plates; the target is seen when any line of sight is clear of walls, terrain, structures and other robots and lies inside the camera frustum.
- Ground cameras cover 100° horizontally and 70° vertically and turn with the real muzzle direction.
- `observation["enemy_drones"]` lists enemy aerial robots your observers see (position, velocity, state).
- Enemy projectiles are visible only in sight; your own are always visible. Rune targets are reported only while an own observer is within vision range of the rune center.

**Public information (not limited by sight)**

- Slot, role, HP, max HP and alive state of every robot on both teams (the `referee` snapshot, without positions);
- HP, owner, armor state and destruction history of both bases and outposts;
- Controller and progress of the four control positions (`positions`) and both teams' control degree (`referee["control"]`);
- Both teams' attack damage, both teams' assembly states and buff-card occupancy;
- The full state of all your robots (aerial robots included) and your economy (including the logistics factor `referee["logistics"]`);
- The map, rule parameters and robot designs.

**Hidden**: the enemy's coins, ammo, heat, experience, code and private state, and anything about the position of enemy robots you cannot see. Aim only with `enemies` or intelligence your teammates send.

## 4. Rules

### 4.1 Shooting and damage

| Source | Damage | Valid when |
| --- | --- | --- |
| 17 mm projectile | 20 | hits an armor plate with normal speed > 12 m/s; one hit per plate per 0.05 s |
| 42 mm projectile | 200 | normal speed > 8 m/s; one hit per plate per 0.2 s |
| Aerial robot impact | 200 | only on base armor and the outpost's middle armor; see "Aerial Robot System" |

- Damage = base damage × attack multiplier × (1 − defense + vulnerability), rounded. Buffs of the same kind take the maximum and do not stack.
- **42 mm projectiles count only while your heavy robot is "online"**: it fired within the last 4 s and is alive (or died less than 3 s ago). The heavy robot's first 42 mm shot completes the launcher installation and deals no damage, heat or speed check.
- Heat: +10 per 17 mm shot, +100 per 42 mm shot, cooled every 0.1 s. Above the cap the launcher locks until heat returns to 0; exceeding the cap by 100 (17 mm) / 200 (42 mm) or more locks it **permanently**.
- Muzzle speed: 17 mm limit 25 m/s, excess of 0–5 / 5–10 m/s locks for 15 / 20 s, more than 10 m/s locks permanently; 42 mm limit 16.5 m/s, up to 18 m/s locks for 15 s, faster locks permanently. Every default model fires below its limit.
- Dead robots leave wrecks that block paths and sight; their heat resets at death.

### 4.2 Coins, ammo, healing and respawn

- Each team receives 800 coins at 1 s, +100 at 61, 121, 181, 241 and 301 s, and +300 at 361 s. Tech-core assemblies add income (see "Tech-Core Assembly").
- Buying ammo (`buy_ammo={"amount": n, "remote": bool}`):

| Caliber | Local exchange | Remote exchange | Team cap |
| --- | --- | --- | --- |
| 17 mm (infantry, sentry) | 10 rounds / 10 coins, multiples of 10 | 100 rounds / 150 coins, delivered after 6 s | 1000 |
| 42 mm (heavy) | 1 round / 10 coins | 10 rounds / 150 coins, delivered after 6 s | 100 |

  Local exchange requires your **own base, own supply zone or own high point**, or an outpost card of an outpost **your team fully controls** (contact counts for 2 s after leaving). Remote exchange requires being "disengaged" (no shot fired and no damage taken for 6 s). Weak robots cannot exchange.
- Remote healing `remote_heal=True`: while disengaged, costs 50 + ⌈t/60 × 20⌉ coins and restores 60% × λ of max HP after 6 s.
- Supply-zone healing: 10% × λ of max HP per second; 25% × λ while disengaged after 240 s. Healing on the card of an outpost your team fully controls runs at half that rate.
- **Logistics factor λ = 1 − base HP lost / 20000** (`referee["logistics"]`). The more your base has lost, the slower you heal and respawn.
- Respawn: a dead robot's progress rises by 1 per second (by 4 in your supply zone or while your base is below 4000 HP); it needs (10 + t/10 + 20 × instant respawns so far) / λ. A normal respawn returns 10% HP and 30 s of invulnerability, and the robot stays "weak" (cannot fire or receive buffs) until it touches your base or supply zone (or the card of a fully controlled outpost).
- Instant respawn `revive=True`: costs ⌈t/60⌉ × 80 + level × 20 coins (the sentry counts as level 1); full HP, weakness and invulnerability that both end after 3 s, and double power for 4 s.
- Coins are shared by the team. Simultaneous purchases settle in slot order, and a request the balance cannot cover simply fails.

### 4.3 Control Positions and Control Degree

The core of the 2027 rules is four **control positions** (`observation["positions"]`):

| Position | Cards | Notes |
| --- | --- | --- |
| `red_outpost` / `blue_outpost` | that team's outpost card + that team's central-highland card | fully controlled by its owner at the start |
| `red_base` / `blue_base` | that team's base card + that team's fortress card | only the original owner can hold it fully |

- Each position has a `controller` and a `control` level (`full` or `temporary`).
- **Capture**: on a position the other team fully controls, when only your robots activate any of its cards and none of theirs do, after 5 s it becomes your **temporary control**. Progress falls back at the same rate when you leave and pauses while both teams are on the cards.
- **Becoming full**: when the temporary holder has had no robot on the cards for 5 s, an outpost position passes to the other team's full control; a base position always returns to its original owner.
- **Outpost destroyed**: full → the same team's temporary control; temporary → the same team's full control. Whenever an outpost position becomes some team's full control while its outpost lies destroyed, the outpost is **rebuilt at 500 HP for the new controller** and is from then on that team's outpost (its own shots no longer damage it).
- **Control degree**: +1 per second while controlling (fully or temporarily) both outpost positions; +3 per second while controlling both base positions. Control degree never decreases and is the first timeout criterion.
- **Base invulnerability**: while a team fully controls its own outpost position, its base takes no damage at all. To damage a base you must first take full control of its outpost position away (capture it, or destroy the outpost).
- Central-highland cards are exclusive: the team already on a card keeps it and the other team's robots cannot activate it.

### 4.4 Structures and the fortress

- Bases have 10000 HP; outposts 1000 HP (500 after a rebuild). The outpost's three middle plates rotate with its rotor until 180 s; its top armor deals no damage in 2027.
- The base's three upper plates can always be hit by 17 mm, 42 mm and aerial impacts; its three large plates are exposed only once "opened". **A base's armor opens after enemy robots spend a total of 10 s on its fortress card** (the timer resets after more than 3 s away).
- **Own fortress**: active while your team does not control its own outpost position (the enemy holds it temporarily or fully). One own robot holds the card: 50% defense, a cooling bonus of min(75, ⌊max base HP lost/80⌋), and a reserve of min(500, 100 + ⌊max base HP lost/15⌋) rounds that is spent first when firing from the card (10 reserve units per 42 mm shot).
- **Enemy fortress**: after 180 s, a team that controls the enemy outpost position may activate the enemy fortress card (taking 100% vulnerability). 10 s there opens the enemy base armor, and standing there also advances temporary control of the enemy base position.

### 4.5 Buff cards and terrain crossings

| Buff | Condition | Effect |
| --- | --- | --- |
| Base | own base card | 50% defense |
| High point | own high-point card | 50% defense, local exchange |
| Central highland | central card (exclusive) | 25% defense |
| Supply zone | own supply zone | healing, faster respawn, local exchange; the heavy robot is invulnerable inside |
| Assembly | own assembly zone | a heavy robot that is not weak is always invulnerable, whether or not an assembly is running |
| Road crossing | low road card then high road card within 3 s | 25% defense for 5 s, 15 s cooldown |
| Highland crossing | low highland card then central card within 5 s | 25% defense for 30 s |
| Tunnel over | both tunnel end cards within 3 s (over the roof) | 25% defense for 30 s |
| Tunnel through | end card, middle card under the roof, end card within 3 s | cooling ×1.5 for 120 s |

- A buff card keeps working for 2 s after leaving it. Weak robots cannot activate cards.
- Holding two different crossing buffs raises the defense to 50%.
- Infantry earn 300 XP for their first road, highland and tunnel crossing and for first reaching the high point.

### 4.6 Tech-Core Assembly

The **heavy robot** handles assembly in 2027. Your resource hub starts with six energy units. In the simulator the heavy can carry three at once, one in each storage bay and one in the gripper. At the assembly zone it inserts the gripped unit into the tech core first.

- Start times: level 1 at 0 s, level 2 at 60 s, level 3 at 120 s, level 4 at 180 s, each after completing the previous level.
- Steps (commands settle every 0.1 s): level 1 insert → confirm; level 2 insert → lift → confirm; levels 3 and 4 insert → lift → flip 90° → rotate to the target angle (±5°) → confirm. Every step checks actual tool position, direction and wrist roll. Levels 3 and 4 require 0.4 s at the target rotation before confirmation; an incorrect confirmation locks retries for 1 s.
- Level 4 needs **two** cores (your own and one borrowed from the opponent), can be completed once per team, and has 45 s; insertion, lifting, rotation and confirmation must each finish on both cores within 5 s (the flip step is exempt). Dual-arm models use `assembly_core=2` to work both cores at once; single-arm models alternate `assembly_core=0/1`.
- First-completion rewards:

| Level | Reward | Repeat completions |
| --- | --- | --- |
| 1 | heavy robot to level 5; tech income +40 per 10 s | +4 per 10 s |
| 2 | heavy level 7; infantry level cap 7; income +20 | +8 per 10 s |
| 3 | heavy level 10; infantry level cap 10; 25% team defense; **unlocks the heavy launcher**; income +20 | +12 per 10 s |
| 4 | 50% team defense; income +40 | cannot repeat |

- Levels 1–3 have no extra attempt timeout, and successful assemblies have no repeat cooldown. Level 4 has 45 s after the cores arrive. Failed retries retain the pose and target rotation; only success generates a new set. The heavy robot cannot fire during assembly; death or 15 s without detecting its assembly card fails the attempt.

### 4.7 Power Rune

- The rune stands on the gantry at the field center (14, 7.5). Its red and blue faces share one axis and turn together, each with 5 arms (target radius 0.15 m on a 0.7 m arm). Teams activate independently and may only hit the face turned toward them (axis direction in `arena["rune"]["axis_yaw"]`).
- **Infantry or the sentry** start an activation: `rune_start=True` (alive and not weak, anywhere). Only 17 mm counts, with normal speed above 12 m/s; 42 mm has no effect.
- Targets are in `observation["runes"][own]["targets"]` (`arm, x, y, z, radius, lit`); `lit=True` marks the target to hit now. Positions are reported only while an own observer is within vision range. Aim with `dict(target, kind="rune_target")` in `sdk.aim_pitch`.
- Small rune (0–180 s, one chance at 0 s and one at 90 s): hit 5 different lit arms, each within 2.5 s; a wrong hit or timeout resets the progress, and the whole attempt has 20 s. Effect: 25% defense for the team and structures for 45 s, and infantry XP doubles (at most 1200 extra per team).
- Large rune (one chance each at 180, 255 and 330 s): each round lights 2 targets; hit the first within 2.5 s and optionally the second within 1 s more; 5 rounds give 5–10 valid hits. The average ring decides an attack multiplier of 1.5–3, 25–50% defense and cooling ×1–×5 for 30–60 s; living infantry share 750 XP.
- Motion: small runes and large runes outside activation rotate at π/3 rad/s. During a large activation the shared shaft follows a·sin(ωt)+2.090−a; each new large activation resets t, a and ω.
- **2027 shrinking rule**: after your team's first large activation only hits on ring 4 or better (closer to the center) count; after the second, only ring 7 or better (one ring per 1.5 cm from the center, 10 at the center).

### 4.8 Levels, experience and performance

- **Only infantry gain experience**: 1 per 17 mm shot fired, 4 per HP of robot damage, 2 per HP of outpost damage, 1 per 2 HP of base damage, rounded up for odd damage; a kill gives 50 × victim level × (1 + 0.2 × level gap); first terrain crossings give 300.
- When a damage or kill source cannot gain XP, eligible living infantry below their cap share it according to projectile caliber; non-projectile XP is shared among all eligible infantry. Shares are rounded to one decimal place.
- The infantry level cap starts at 5, becomes 7 after a level-2 assembly and 10 after a level-3 assembly.

| Level | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Total XP | 0 | 550 | 1100 | 1650 | 2200 | 2750 | 3300 | 3850 | 4400 | 5000 |

- Infantry chassis and launcher profiles can only be chosen with `profile` at `tick == 0` and lock afterwards. Without an explicit selection, all infantry use the HP chassis and cooling launcher. Model recommendations apply only when selected explicitly.

Chassis (HP / power):

| Level | HP chassis HP | Power W | Power chassis HP | Power W |
| --- | ---: | ---: | ---: | ---: |
| 1 | 200 | 45 | 150 | 60 |
| 2 | 225 | 50 | 175 | 65 |
| 3 | 250 | 55 | 200 | 70 |
| 4 | 275 | 60 | 225 | 75 |
| 5 | 300 | 65 | 250 | 80 |
| 6 | 325 | 70 | 275 | 85 |
| 7 | 350 | 75 | 300 | 90 |
| 8 | 375 | 80 | 325 | 95 |
| 9 | 400 | 90 | 350 | 100 |
| 10 | 400 | 100 | 400 | 100 |

Launcher (heat cap / cooling per second):

| Level | Cooling launcher Heat cap | Cooling /s | Burst launcher Heat cap | Cooling /s |
| --- | ---: | ---: | ---: | ---: |
| 1 | 40 | 12 | 170 | 5 |
| 2 | 48 | 14 | 180 | 7 |
| 3 | 56 | 16 | 190 | 9 |
| 4 | 64 | 18 | 200 | 11 |
| 5 | 72 | 20 | 210 | 12 |
| 6 | 80 | 22 | 220 | 13 |
| 7 | 88 | 24 | 230 | 14 |
| 8 | 96 | 26 | 240 | 16 |
| 9 | 104 | 28 | 250 | 18 |
| 10 | 120 | 30 | 260 | 20 |

- The heavy robot uses no experience; its performance rises with assemblies (see "Heavy Robot"). The sentry keeps fixed automatic parameters (400 HP, heat cap 260, cooling 30/s, 100 W) and counts as level 1 when killed.

### 4.9 Power

- Chassis power caps are listed above. Drawing more first consumes a 60 J buffer; when the buffer is empty the chassis loses power for 5 s. The absolute cap is 200 W.
- 2027 has no 2026 chassis energy pool and no wireless charging.

### 4.10 Penalties

- The referee only penalizes objectively decidable behavior (for example excess muzzle speed or leaving the field) and never randomly judges intent. A yellow card removes 15% HP from the offender (5% from teammates); three yellow cards send the robot off. A yellow card also cuts the sentry's chassis power for 2 s. An aerial robot leaving the field receives a red card.

## 5. Robot Mechanics

### 5.1 Heavy Robot

The heavy robot combines the 2026 hero and engineer: it starts without a launcher, first carries energy units with its arm to complete tech-core assemblies, then fits its modular 42 mm launcher at the workbench and becomes the team's only 42 mm firepower.

**Performance stages** (no experience):

| Stage | HP | Power W | Heat cap | Cooling /s |
| --- | ---: | ---: | ---: | ---: |
| start | 400 | 50 | — | — |
| level-1 assembly | 450 | 50 | — | — |
| level-2 assembly | 500 | 50 | — | — |
| level-3 assembly or launcher fitted | 600 | 50 | 300 | 100 |

- 50% defense from the start until 180 s (or until the launcher is installed). While not weak, it is always invulnerable inside your supply zone or on your assembly card, whether or not an assembly is running and with no time budget.
- **Picking up energy units.** At your resource hub (`zone_center(arena, "red_resource")` for red, mirrored for blue), keep sending `pick_unit=True` through pickup. After both bays fill, the gripper can carry one more unit. Even a dual-arm heavy can carry only one extra unit. Check `teams[own]["energy_units_left"]` for the remaining stock. Each team starts with six units and gets no replacements.
- **Assembly**: drive into your assembly zone carrying a unit and send `assembly=level`. Once the core is in place, include the current step's command in every action: `assembly_insert=True` → `assembly_lift=True` → `assembly_flip=True` → `assembly_rotate=target angle (degrees)` → `assembly_confirm=True` (level 1 is insert and confirm only; level 2 adds the lift). An arm in automatic mode aligns itself with the core; the chassis must be still to confirm. `observation["assemblies"][own]` shows `operation`, `cores[k]["operation"]`, `target_rotation` and `blocked_reason`.
- Level 4 needs 2 carried units. `assembly_core=0` works your own core, `1` the borrowed core, and dual-arm models may send `2` to work both. The cores have independent rotation targets: use `assembly_rotate` for the first arm and `assembly_rotate2` for the second when working simultaneously; a single arm uses `assembly_rotate` for its selected core. Paired steps must finish on both cores within 5 s (the flip is exempt).
- **Launcher** (`launcher`): `locked` → `unlocked` → `installing` → `fitted` → `installed`; it may also be fitted before the unlock (`locked` → `installing` → `fitted`), but it cannot fire until the usage right arrives.
  - Unlock: your team completes a level-3 assembly, or match time reaches 300 − M/50 − 2N/3 s (M is the opponent's largest base-HP lead over you this match, N its largest control-degree lead; the current value is `teams[own]["launcher_unlock_s"]`).
  - Fitting: park at your workbench (`sdk.workbench_point(robot, arena)`, within 0.45 m), stay still (< 0.05 m/s) and send `install_launcher=True` in **every action**; `launcher_progress` rises to 1 and the state becomes `fitted`. Moving or stopping the command returns it to `unlocked` (`locked` before the unlock).
  - Early fitting (rules Q&A clarification): you may fit the module at the workbench before your team has the usage right; it reads `fitted`, but the launcher stays unpowered until the unlock: `fire` does nothing, and enemy armor keeps shielding 42 mm damage because no heavy round has been fired. The module's mass counts from the moment it is fitted, and the 50% defense still lasts until `installed` or 180 s.
  - The first 42 mm shot after fitting is the referee check (state becomes `installed`) and deals no damage. Real firepower starts after it.
- 42 mm ammo can only be bought (local 1 round / 10 coins, remote 10 rounds / 150 coins); the team cap is 100 rounds.
- **Righting teammates**: 2027 has no engineer, so the heavy robot's arm rights tipped teammates: park at `sdk.rescue_point(robot, target)` and send `rescue=teammate slot` (serial-leg models right themselves).

### 5.2 Sentry

The sentry is fully automatic and has no experience or levels: 400 HP, heat cap 260, cooling 30/s, 100 W chassis power and 300 rounds of 17 mm at the start.

- **Supply**: every 60 s it accrues a ration of 100 rounds; entering your supply zone collects all pending rations at once (an `ammo_delivered` event). It can also buy ammo with coins.
- **Postures** (`posture="attack"|"defense"|"move"`, default `move`): after a switch no further switch for 5 s. A posture weakens after 180 s of total use. Each posture has a 15 s enhancement budget (`posture_enhanced=True`) and leaves enhancement when it runs out.

| Posture | normal | decayed (180 s in that posture) | enhanced (15 s budget) |
| --- | --- | --- | --- |
| attack | cooling x3; vulnerability +25%; chassis power x0.5 | cooling x2; vulnerability +25%; chassis power x0.5 | no heat per shot; vulnerability +25%; chassis power x0.5 |
| defense | cooling x0.33; defense 50%; chassis power x0.5 | cooling x0.33; defense 25%; chassis power x0.5 | cooling x0.33; defense 99%; chassis power x0.5 |
| move | cooling x0.33; vulnerability +25%; chassis power x1.5 | cooling x0.33; vulnerability +25%; chassis power x1.2 | cooling x0.33; vulnerability +25%; chassis power 200 W |

- `posture_time` holds the seconds spent in attack, defense and move. A yellow card cuts the sentry's chassis power for 2 s.
- The sentry may start rune activations but gains no experience, and counts as level 1 when killed.

### 5.3 Aerial Robot System

Slot 6 is a hangar fixed on your hangar platform carrying 2–4 fully automatic aerial robots (count per model). Aerial robots **cannot shoot**; they can only ram **base armor** and the **outpost's middle armor** (never the rune, hangars or robots). They have no HP and cannot be destroyed, but:

- Each valid impact deals 200 damage (reduced by the target's defense) and wears the guard once; when the guard's strikes are used up the robot is disabled (`state="disabled"`). Each 17 mm hit wears 0.25 strikes and pushes it by the projectile's momentum; a 42 mm hit disables it outright. A landed or fallen aerial robot (`state="down"`) can take off again.
- A valid impact needs a normal speed of at least 1.5 m/s and enough impulse (simulation thresholds in `simulation_assumptions["drone_impact"]`); each plate counts once per 0.2 s.
- Batteries drain with the real hover power and **do not recharge in the hangar**; an empty battery makes it fall.
- Flight is capped at 2.35 m (the fence is 2.4 m); leaving the field is a red card.
- While a team fully controls its own outpost position its base is invulnerable, so ramming the base usually waits until the enemy outpost position is taken; ramming the enemy outpost is valid at any time (except an outpost rebuilt for your own team).

Command them by setting `drones={"1": command, "2": command, ...}` in slot 6's action (keys are robot numbers from 1):

| Command | Meaning |
| --- | --- |
| `{"launch": True}` | take off from the hangar (climbs vertically for about 0.6 s first) |
| `{"goto": [x, y, z]}` | fly toward a point (proportional; slower when close) |
| `{"move": [vx, vy, vz]}` | velocity intent, each in [−1, 1], scaled by the robot's reference / climb speed |
| `{"dock": True}` | return to the hangar and dock |
| `{"land": True}` | land where it is |

`robot["drones"]` reports each robot's `state` (`docked`/`flying`/`down`/`disabled`), `x, y, z`, velocity, `battery_wh`, `integrity`, `strikes` and `dock`. `sdk.strike_plan(drone, plate)` returns a command that first flies in front of a plate and then rams it at full speed once lined up; `sdk.hostile_plates(obs, "outpost"|"base")` lists plates you may ram.

### 5.4 Infantry

- The only role that gains experience; its level cap follows assembly progress (5 / 7 / 10).
- Starts rune activations; earns +300 XP each for its first road, highland and tunnel crossing and for first reaching the high point.
- Best suited to holding control positions: 5 s on the enemy outpost or central-highland card captures the enemy outpost position, which starts your control degree and is required before the enemy base can be damaged.
- Wheel-legged models support `leg_height`, `jump` and `lean` and cannot strafe; step-climbing models (`step_climb_m` > 0) climb the high-point steps and hop onto tunnel roofs.
- Folding models send `transform=True` to fold the turret; once `transform_progress` reaches 1 they pass through 0.25 m tunnels for the 120 s cooling ×1.5 buff. Firing is disabled while transforming.

## 6. Interface Reference

### 6.1 The act function

```python
def act(observation: dict, state) -> tuple[dict, object]:
    ...
    return actions, new_state
```

- Called every 0.1 s. The match advances every 0.05 s, so `tick` grows by 2 per decision; `tick == 0` on the first call.
- `actions` maps slot strings to action dicts, for example `{"3": action(...)}`. A robot without an action this decision gets an empty action (stop, no fire).
- An action stays in effect until the next decision (0.1 s, two match steps).
- `state` is the `new_state` you returned last time, `None` on the first call. It must be JSON-serializable and at most 32 KiB.
- `random` is seeded deterministically. Do not rely on wall-clock time; use `observation["time"]`.

### 6.2 Observation

| Field | Content |
| --- | --- |
| `season` | `"2027"`; one program can tell 2026 and 2027 rules apart with it |
| `tick`, `time`, `remaining` | match steps, elapsed and remaining seconds |
| `team`, `controlled_ids` | `"red"` or `"blue"`; slots you control (strings) |
| `robots` | full state of all your robots (table below) |
| `enemies`, `enemy_drones` | visible enemy robots (wrecks included) and visible enemy aerial robots |
| `messages`, `message_inboxes` | team messages |
| `vision` | what each controlled observer sees, with camera parameters |
| `positions` | the four control positions: `owner, kind, zones, controller, control (full/temporary), progress, active` |
| `bases`, `outposts` | `x, y, z, hp, max_hp, owner, armor_open, ever_destroyed, rotation, rotation_stopped, armor_plates` |
| `teams` | your economy: `resources` (coins), `purchased_17/42`, `tech_income`, `level_cap`, `completed_difficulties`, `control` (control degree), `energy_units_left`, `launcher_unlock_s`, `fortress_ammo`, `attack_damage` and more; for the enemy only `attack_damage` and `control` |
| `zones` | each buff card's `owner`, `occupants`, `contested` |
| `runes`, `assemblies` | your rune; both teams' assembly states (with `cores`, `operation`, `blocked_reason`) |
| `projectiles` | visible projectiles |
| `arena` | map geometry |
| `referee` | referee snapshot: `robots` (no positions), `bases`, `outposts`, `positions`, `control` (both teams), `logistics` (your λ), `economy`, `events` |
| `logistics`, `logistics_effects` | your logistics coefficient λ and what table 5-19 currently resolves to: `respawn_time_scale`, `supply_heal_scale`, `remote_heal_scale`, `interaction_bandwidth_bytes` (effective per-message byte cap), `fpv_resolution` (`width`, `height`, `pixels_scale`) |

Common fields of each robot in `robots`:

| Field | Meaning |
| --- | --- |
| `id`, `slot`, `model_slot`, `team`, `role` | `role` is `heavy`, `infantry`, `aerial` or `sentry` |
| `x, y, z`, `vx, vy, vz`, `heading`, `aim`, `pitch` | position, velocity, chassis heading, turret yaw and pitch |
| `hp`, `max_hp`, `alive`, `weak`, `invulnerable` | health and status |
| `ammo`, `heat`, `max_heat`, `cooling_rate`, `overheated` | ammo and heat |
| `level`, `experience` | level and experience (infantry; the heavy level comes from assemblies) |
| `defense_buff`, `attack_multiplier`, `vulnerability`, `cooling_multiplier` | current buffs |
| `power_limit`, `buffer_energy_j`, `powered` | power |
| `respawn_progress`, `respawn_required` | respawn progress |
| `last_shot_time`, `last_damage_time` | disengaged when the current time is at least 6 s past both |
| `pending_ammo`, `pending_heal` | remote purchases and healing on the way |
| `launcher`, `launcher_progress` | heavy launcher state and fitting progress |
| `carried_units`, `unit_pickup` | `carried_units` counts the occupied storage bays (0–2). Add one to the total on board if `(robot.get("unit_pickup") or {}).get("stage") == "carrying"` |
| `arm_joints`, `arm_tip`, `arm_mode` | Joint positions, tool tip and control mode of the heavy robot’s arm |
| `posture`, `posture_enhanced`, `posture_time`, `posture_enhanced_time`, `posture_ready_at` | sentry posture |
| `drones` | each aerial robot of an aerial system |
| `legs`, `transform_progress`, `upright`, `tipped` | leg lengths, folding progress, tipping |

### 6.3 Action

Build actions with `sdk.action(...)`, which rejects unknown fields early.

| Field | Value | Applies to | Meaning |
| --- | --- | --- | --- |
| `move` | `(vx, vy)` | ground | world-frame velocity intent in [−1, 1] |
| `heading` | radians | ground | chassis heading |
| `yaw_rate` | rad/s, ±12 | ground | chassis spin target (overrides `heading`) |
| `aim`, `pitch` | radians | ground | turret world yaw and pitch |
| `fire` | bool | ground shooters | fire during this decision |
| `power` | watts | ground | chassis power budget |
| `buy_ammo` | `{"amount": n, "remote": bool}` | heavy, infantry, sentry | buy ammo |
| `remote_heal` | bool | ground | remote healing |
| `revive` | bool | ground | instant respawn while dead |
| `leg_height`, `jump`, `lean` | m / 0–1 / rad | wheel-legged | leg length, jump, body pitch |
| `transform` | bool | folding models | fold / unfold the turret |
| `profile` | string or dict | infantry | performance choice, only at `tick == 0` |
| `rune_start` | bool | infantry, sentry | start a rune activation |
| `pick_unit` | bool | heavy | pick an energy unit at your resource hub |
| `assembly` | 1–4 | heavy | start an assembly |
| `assembly_insert`, `assembly_lift`, `assembly_flip` | bool | heavy | insert, lift, flip |
| `assembly_rotate` | degrees | heavy | target rotation angle |
| `assembly_confirm` | bool | heavy | confirm the assembly |
| `assembly_core` | 0 / 1 / 2 | heavy | which level-4 core to work (2 = both, dual arm) |
| `install_launcher` | bool | heavy | fit the launcher at the workbench; keep sending |
| `rescue` | slot | heavy | right that tipped teammate with the arm |
| `arm`, `arm2` | dict | heavy | direct arm control (`{"tip": [...], "dir": [...]}`, `{"joints": [...]}` or `{"stow": True}`); omit for automatic |
| `posture` | `"attack"`, `"defense"`, `"move"` | sentry | switch posture (5 s cooldown) |
| `posture_enhanced` | bool | sentry | enhance the current posture or stop |
| `rune_start` | bool | sentry | start a rune activation |
| `drones` | `{"1": command, ...}` | aerial system | one command per aerial robot, see "Aerial Robot System" |
| `messages` | list | all | team messages, see "Team Messages" |

Operations that do not apply to the robot or its current state have no effect; some are recorded as `invalid_action` events in the replay. A misspelled field disables the whole program; `sdk.action` reports it in your own code first.

### 6.4 SDK

`sdk.py` is the only helper library available in matches. It only performs public calculations and reveals nothing extra. The general 2026 helpers (`nearest_enemy`, `aim_at`, `aim_pitch`, `ballistic_reachable`, `intercept`, `can_fire`, `navigate`, `toward`, `distance`, `terrain_height`, `referee_info`, `message`) work in 2027 too and already handle 42 mm ballistics, heavy launcher states and forbidden areas per season. New in 2027:

| Function or constant | Purpose |
| --- | --- |
| `rules(obs)`, `RULES_2027`, `season_of(obs)` | full rule parameters of the current season |
| `TEAM_SLOTS_2027`, `DESIGNS` | 2027 slots and robot designs |
| `position(obs, name)`, `controls(obs, name, team=None)`, `control_degree(obs, team=None)` | control positions and control degree |
| `zone_center(arena, zone_id)` | a buff card's center, e.g. `"blue_central"`, `"red_supply"` |
| `workbench_point(robot, arena)`, `launcher_ready(robot)` | workbench parking point; launcher unlocked and waiting to be fitted (fitting before the unlock is also allowed, see "Heavy Robot") |
| `resource_pickup_point(robot, arena)`, `assembly_work_point(robot, arena)` | resource-hub pickup point and assembly parking point |
| `drones(robot)`, `strike_plan(drone, plate)`, `hostile_plates(obs, kind)` | aerial robots, ramming plan and rammable plates |

Aim at an outpost with `dict(obs["outposts"][enemy], kind="outpost")` and at a rune target with `dict(target, kind="rune_target")`. `sdk` precomputes both seasons' navigation graphs at import time, outside the decision time limit.

### 6.5 Team Communication

Every control mode supports robot-addressed communication. Each robot may set `messages` in its own action, sending at most four per decision. Delivery happens at the next decision, 0.1 s later, independently of distance, camera visibility or whether the robot is alive.

An independent process continues to receive its addressed messages in `obs["messages"]`. `obs["message_inboxes"][obs["controlled_ids"][0]]` exposes the same inbox.

```python
from sdk import action, message

def act(obs, state):
    slot = obs["controlled_ids"][0]
    received = obs["messages"]
    return {slot: action(messages=[message({"intent": "advance"})])}, {"received": received}
```

- `message(data)` broadcasts to the other robots in your actual lineup. `message(data, to="2")` addresses an own deployment slot: 1,3,4,6,7 in fixed lineups, or the actual instance IDs in free battle. Never address yourself or opponents. The host authenticates the sender from the action's robot slot.
- The raw format is `{"to": "all" or a teammate slot string, "data": JSON value}`. Encoded data is at most 512 bytes. Messages and physical operations must together fit each robot's 1 KiB action budget. The four-message limit is per robot, including whole-team mode.
- Received envelopes are `{"from": "red-1", "to": "red-2", "tick": 0, "delivery_tick": 2, "data": ...}`. Inboxes start empty; each envelope appears once at the next decision. Keep useful reports in `state`.
- Ordering follows sender instance number and message-list order, regardless of action-dictionary or process completion order. Missing free-battle recipients receive nothing. Disabled programs no longer send or process messages.
- Messages do not modify visual `enemies` or automatically share private independent-process state. Report sightings, targets and intentions explicitly, with timestamps and appropriate handling of stale reports.
- Replay decision steps store sends in `actions[i]["communication"]`, with sender, recipient list, send/delivery ticks and data. Messages never enter physics or resend during the held-action simulation step.

## 7. Practice and Submission

Run every command from your workspace:

```bash
python3 -B arena.py status                  # remaining time, submitted versions, practice jobs
python3 -B arena.py test [options]          # start a batch of practice games with the current five strategy source files
python3 -B arena.py results JOB_ID           # practice progress and results
python3 -B arena.py replay JOB_ID --game 0   # save the full replay of game 0 into practice/
python3 -B arena.py submit                   # submit the current five strategy source files
```

### 7.1 Practice Games

| Option | Default | Meaning |
| --- | --- | --- |
| `--opponent` | `baseline` | `baseline`: the public baseline strategy (defensive); `self`: your current code against itself; or one of your own submitted versions listed by `status`; tasks with visible reference strategies also accept a directory name from `reference/` |
| `--duration` | 30 | Seconds per game, 1–420; real matches last 420 |
| `--games` | 1 | Number of games; seeds count up from `--seed` |
| `--seed` | 42 | Seed of the first game |
| `--swap-sides` | off | Play each seed once as red and once as blue, doubling the games |

```bash
python3 -B arena.py test --opponent baseline --duration 30
python3 -B arena.py test --opponent self --duration 420 --games 4 --swap-sides
python3 -B arena.py test --opponent VERSION --duration 420 --games 2 --seed 200
```

- Starting a batch snapshots the current `robot_1.py`, `robot_3.py`, `robot_4.py`, `robot_6.py`, `robot_7.py`; later edits do not affect that batch.
- Only one batch can run at a time, and the service may queue it when busy. Queueing and running both count against your development time; a 420 s game takes several minutes of real time, so plan for it.
- Practice uses the same container and limits as real matches. It is unranked and does not use up any real matches.
- In practice your program controls all of your robots; with `self`, both sides run your code.

### 7.2 Results and Replays

- `results` returns, for each game, the winner, the reason, the end time, which side you played (`candidate_team`), both teams' data (attack damage, kills, coins and more) and how many times your program failed (`policy_errors`). When your program fails, `diagnostics` includes the error and its latest log lines (including `print` output).
- `replay` saves the full replay into `practice/`: the whole-field state at every step, both sides' actions and all events, ready for your own analysis scripts. A 420 s replay is about 300 MB, so download only what you need.

### 7.3 Submitting

- `submit` saves the current `robot_1.py`, `robot_3.py`, `robot_4.py`, `robot_6.py`, `robot_7.py` as an immutable version and returns its version id.
- You may submit many times; **your last successful submission before the deadline is your entry**. Earlier versions can be practice opponents (`--opponent VERSION`).
- Before submitting, check that `showcase.json` is ready with your own model name in `generated_by.model`, that practice showed no errors or timeouts, that nothing depends on files in `practice/`, and that the worst-case decision time is well under 200 ms.
- Do not leave your last submission to the final moment, and never treat practiced-but-unsubmitted code as your entry. After the deadline you can still read existing results and replays, but you can no longer practice or submit.

## 8. Starter Code and Strategy Tips

The `robot_1.py`, `robot_3.py`, `robot_4.py`, `robot_6.py`, `robot_7.py` in your workspace is already a complete, runnable template you can improve directly. The minimal skeleton below only illustrates the 2027 interface and is not a strong strategy:

```python
from sdk import (action, aim_at, aim_pitch, can_fire, nearest_enemy, navigate,
                 workbench_point, launcher_ready, drones, hostile_plates, strike_plan)

def act(obs, state):
    actions = {}
    for robot in obs["robots"]:
        slot = str(robot["slot"])
        if slot not in obs["controlled_ids"]:
            continue
        try:
            actions[slot] = decide(robot, obs)
        except Exception:
            actions[slot] = action()        # hold still on errors instead of being disabled
    return actions, state

def decide(robot, obs):
    arena = obs["arena"]
    if robot["role"] == "aerial":
        commands = {}
        plates = hostile_plates(obs, "outpost")
        for d in drones(robot):
            if not plates or d["battery_wh"] < 0.4:
                commands[str(d["index"])] = {"dock": True}
            elif d["state"] == "docked":
                commands[str(d["index"])] = {"launch": True}
            else:
                mode, value = strike_plan(d, plates[0])
                commands[str(d["index"])] = {"goto": list(value)} if mode == "approach" else {"move": list(value)}
        return action(drones=commands)
    if not robot["alive"]:
        return action(revive=True)          # no effect without enough coins
    if robot["role"] == "heavy" and launcher_ready(robot):
        point = workbench_point(robot, arena)
        near = abs(robot["x"] - point[0]) + abs(robot["y"] - point[1]) < 0.3
        return action(move=(0, 0) if near else navigate(robot, point, arena), install_launcher=near)
    if obs["time"] > 1.2 and robot["ammo"] < 20 and robot["role"] != "heavy":
        return action(buy_ammo={"amount": 100, "remote": True})
    enemy = nearest_enemy(robot, obs)
    if enemy is None:
        return action(posture="move") if robot["role"] == "sentry" else action()
    return action(aim=aim_at(robot, enemy), pitch=aim_pitch(robot, enemy), fire=can_fire(robot))
```

**Strategy tips**

- **Control degree decides timeouts.** Capture the enemy outpost position early by holding its outpost or central card with infantry for 5 s, and keep your own outpost position to earn +1 per second. Holding both base positions (the enemy fortress) earns +3 per second.
- **Take the enemy outpost position before attacking the base**: while a team fully controls its own outpost position, its base is immune to all damage. Destroying the enemy outpost downgrades its control; holding the cards for 5 s more takes it over and rebuilds the outpost as yours.
- **The heavy robot's rhythm**: energy units → level 1/2/3 assemblies (income, infantry level cap, team defense) → fit the 42 mm launcher at the workbench → buy 42 mm and hit the outpost and base. A team that falls behind gets its launcher unlocked earlier by the time rule.
- **Aerial robots are consumables**: batteries do not recharge in the hangar and guards survive only a few strikes. Concentrate impacts on the enemy outpost (always valid) or a base that has lost its invulnerability, and stay out of enemy 42 mm fire.
- **The sentry** starts with ammo and suits guarding your outpost and the central highland; switch to `attack` for faster cooling, to `defense` when in danger, and spend enhancement at key moments. Return to the supply zone each minute for 100 rounds.
- Practice with several seeds and `--swap-sides` so the strategy does not work only on one side.

## Appendix: Common Mistakes

- Thinking in 2026 terms: expecting a slot 2 engineer, base HP as the first timeout criterion, or slot 6 firing with `support=True`. 2027 aerial robots only ram.
- Sending `fire=True` with the heavy robot before its launcher is `fitted`, or while a fitted launcher still waits for the team's usage right: nothing fires. The first shot after fitting deals no damage.
- Sending `install_launcher=True` once: park still at the workbench and send it in **every action**.
- Starting an assembly without a carried energy unit, or level 4 with only one.
- Pounding a base while its outpost position is still fully controlled by its owner — the base is invulnerable then.
- Hovering aerial robots without purpose: an empty battery makes them fall, and the hangar does not recharge them.
- Switching sentry postures too often: no switch for 5 s after each.
- Buying amounts that are not batch multiples (17 mm local multiples of 10, remote of 100; 42 mm remote of 10): the request is ignored.
- Raising an exception or timing out in `act`, which disables the program for the rest of the match. Catch exceptions inside `act` and check the worst-case time.
- Submitting for the first time at the deadline.
