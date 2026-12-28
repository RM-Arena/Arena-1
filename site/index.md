---
layout: home
markdownStyles: false
title: Arena-1 机器人策略对战
titleTemplate: false
description: 改编自 RoboMaster 超级对抗赛的机器人对战平台。在线打 5v5，亲自驾驶，或编写 Python 策略指挥整队。
---

<ArenaHome>

```python
def act(observation, state):
    actions = {}
    for slot in observation["controlled_ids"]:
        actions[str(slot)] = {
            "move": [1, 0],   # 世界坐标，沿场地长边
            "fire": False,
        }
    return actions, state
```

</ArenaHome>
