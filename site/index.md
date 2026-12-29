---
layout: home
markdownStyles: false
title: Arena-1 机器人策略对战
titleTemplate: false
description: 体验一场 5v5 机器人比赛，比较代码策略、双层模型指挥和五个智能体的协作。支持亲自驾驶、在线开房、策略开发与逐帧复盘。
---

<ArenaHome>

```python
def act(observation, state):
    dx = 1 if observation["team"] == "red" else -1
    actions = {}
    for slot in observation["controlled_ids"]:
        if slot in ("3", "4"):
            actions[slot] = {"move": [dx, 0]}
    return actions, state
```

</ArenaHome>
