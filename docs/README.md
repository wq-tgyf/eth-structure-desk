# 文档导航

本仓库公开文档统一使用中文；英文仅用于代码标识符、协议名、文件名、命令与组件名称。个人持仓复盘、顾问长期记忆和原始跨设备包只保存在本机，不在公开仓库中。

## 先看这些

| 想了解 | 文档 |
| --- | --- |
| 项目是什么、怎么启动、有哪些接口 | [README.md](../README.md) |
| 当前版本状态、已核验与未核验范围 | [CURRENT_STATE.md](CURRENT_STATE.md) |
| 交易纪律、成本与风险公式、研究记录边界 | [TRADING_DISCIPLINE.md](TRADING_DISCIPLINE.md) |
| 快速报价、缓存策略、图表组件与许可证 | [LIVE_DATA_AND_COMPONENTS.md](LIVE_DATA_AND_COMPONENTS.md) |
| 界面主题与交互规则 | [UI_APPLE_REFRESH.md](UI_APPLE_REFRESH.md) |
| 早期界面重设计记录 | [UI_REDESIGN.md](UI_REDESIGN.md) |
| 后续优化项及验收条件 | [ROADMAP.md](ROADMAP.md) |
| 验证记录与未实测项目 | [VERIFICATION.md](VERIFICATION.md) |
| GitHub 仓库、历史恢复与公开边界 | [GITHUB.md](GITHUB.md) |
| 版本更新摘要 | [CHANGELOG.md](../CHANGELOG.md) |
| 初始交接资料（历史材料） | [HANDOFF.md](../HANDOFF.md) |

## 资料与归档

- [reference/](reference/)：早期原始提示词与需求材料。
- [archive/](archive/)：历史交付压缩包、旧版说明与 SHA-256 清单。
- [screenshots/](screenshots/)：界面版本截图。

## 仓库约定

- 运行环境：Node.js 18 及以上，服务端零第三方依赖，无需安装步骤。
- 检查命令：`npm run check`、`npm test`、`npm run backtest`。
- 页面默认只监听本机回环地址 `127.0.0.1:8770`，不接入自动下单。
- 回测统计不构成收益承诺；页面上的策略证据不足说明与实测面板必须保留。
