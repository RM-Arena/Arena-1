# 策略示例

内置三支 2027 整队策略，默认红方用 Gemini 4 Neon，蓝方用闪击：

- [Gemini 4 Neon](2027/gemini4_neon)，注册阵容为 2712、305、305、2761、2772。详见[打法、验收结果与复测方法](../docs/NEON_2027.md)。
- [Claude Opus 5.6 · 闪击](2027/claude_opus56_blitz)，注册阵容为 2712、305、305、2761、2772。详见[打法、验收结果与复测方法](../docs/BLITZ_2027.md)。
- [GPT63 · Astra Persistent](2027/gpt63_astra_persistent)，注册阵容为 2712、305、305、2763、2772。详见[分工、决策与复测方法](../docs/ASTRA_2027.md)。

`rl_rollout.py` 演示训练接口。

请勿向本目录上传其他策略。所有新增和更新的策略请提交至
[Arena-Strategies](https://github.com/RM-Arena/Arena-Strategies)，按该仓库的赛季/厂商/策略目录结构提交。
