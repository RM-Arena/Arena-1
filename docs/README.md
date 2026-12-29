# Arena-1 文档索引

第一次使用可以直接打开[图文手册](https://rm-arena.github.io/Arena-1/)或看[两季实战演示](../site/demo.md)。下表链接指向同一份源码里的文档，便于对照当前版本。使用 v0.8.1 安装包时，请先看[版本说明](releases/v0.8.1.md)。

## 按任务查找

| 任务 | 先看 | 进一步查阅 |
| --- | --- | --- |
| 开始第一场 | [安装与观战](../site/guide/getting-started.md) | [自由对战和标准赛](../site/guide/matches.md) · [驾驶操作](../site/guide/pilot.md) |
| 和朋友组队 | [在线开房](../site/guide/online.md) | [自建联机服务](ONLINE.md) · [网页联机构建](../deploy/edge/README.md) |
| 看懂胜负 | [从零认识比赛](../site/guide/what-is-arena.md) | [2027 规则图解](../site/guide/rules-2027.md) · [跨赛季对照](../site/guide/seasons.md) · [术语](../site/guide/glossary.md) |
| 让模型上场 | [五种模型模式和调用预算](../site/guide/commanders.md) | [异步作战、动作格式和回放字段](../site/guide/combat.md) |
| 写 Python 策略 | [练习、复盘与提交](../site/guide/strategies.md) | [维护策略库](../site/guide/library.md) · [策略展示文件](STRATEGY_SHOWCASE.md) |
| 批量评测、强化学习 | [CLI 和训练环境](../site/guide/cli.md) | [系统架构](../site/development/architecture.md) · [示例代码](../examples/README.md) |
| 复盘或排错 | [数据回放与录像](../site/guide/replays.md) | [比赛日志](../site/guide/performance.md) · [常见问题](../site/guide/faq.md) |
| 修改场地或机器人 | [战场设置](../site/guide/settings.md) · [机型](../site/guide/robots.md) | [车型编译](../models/robots/README.md) · [硬件设计](ROBOT_HARDWARE_DESIGNS.md) · [2027 检录](ROBOT_INSPECTION_2027.md) |

## 对照规则和策略

- [2027 规则实现与歧义](RULES_2027_IMPLEMENTATION.md) 和[规则实现审计](RULES_IMPLEMENTATION_AUDIT.md)记录对应版本的取舍。当前仿真行为请结合 [Rust 源码](../simulation/src/) 和 [rules.json](../config/rules.json) 核对。
- 三支 2027 内置代码策略各有一份技术说明。[Neon](NEON_2027.md) 侧重高地交火，[闪击](BLITZ_2027.md) 侧重快攻，[Astra Persistent](ASTRA_2027.md) 兼顾控点与重型装配。查看结果时请核对策略版本、种子、对手和阵营。
- 策略工作区会附上对应赛季和控制方式的手册。整队版可直接查阅 [2027 中文](agent_guides/zh/2027/team.md) · [2027 English](agent_guides/en/2027/team.md) · [2026 中文](agent_guides/zh/team.md) · [2026 English](agent_guides/en/team.md)。

## 维护文档

- 网站正文放在 [site/](../site/)，导航在 [navigation.ts](../site/.vitepress/navigation.ts)，版本化的图片和视频放在 [docs/media/](media/)。运行 `bun run docs:dev` 预览，`bun run docs:build` 检查生产构建。不要直接编辑构建时复制到 `site/public/media/` 的文件。
- 参赛手册修改 [agent_guides/source/](agent_guides/source/) 下的中英文片段，再运行 `python scripts/build_agent_guides.py`。用 `python scripts/build_agent_guides.py --check` 检查生成结果。
- 需要发布应用时，先读[从源码运行](../site/guide/development.md)、[构建与发布](../site/development/releases.md)和[贡献指南](../CONTRIBUTING.md)。历史版本见[发布说明](releases/)和[更新记录](../CHANGELOG.md)。
