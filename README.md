# ETH 结构台

面向手动 ETH 交易的本地结构分析面板。聚合行情与多周期指标，展示支撑阻力、条件方案、止损、目标、仓位和到价提醒。保持“辅助判断与纪律”的定位。

当前保存了最新前端改动与两个原始交付物；原项目 9 次提交和首轮整理提交通过 `docs/archive/source-history.bundle` 完整归档。远程 `main` 从导入基线开始维护。整理日期：2026-12-04；v0.6 桌面工作台更新：2026-12-07；v0.7.0 跨设备融合：2026-12-16；公开仓库文档整理：2026-12-18。

## v0.7.0：跨设备融合版

把另一台电脑 2026-12-16 包里的策略规则和“手感”层融入当前版：按当前数据校准回测口径；补齐按钮按下反馈、价格跳动回落过渡、卡片 hover 微抬、周期切换淡出与高对比度强化。保留 v0.6.1 的箱体理论、桌面预案工作台、主题与全部业务规则，也保留当前工作区已有的蓝色顶栏 / 图表与判断双栏布局。个人策略笔记与原始跨设备包只保存在本机，不纳入公开仓库。

## v0.6.0：桌面预案工作台

首屏聚焦当前判断、市场关键位和三条预案；锁定关注项时保存旧点位并与新版并列。大图默认收起，确认状态后才开放复核；可选桌面通知，行情过期时冻结状态。125% 缩放附近增加紧凑桌面布局。测试和已知限制见 [CHANGELOG.md](CHANGELOG.md) 与 [docs/VERIFICATION.md](docs/VERIFICATION.md)。

## v0.5.0：Apple HIG 工作台视觉刷新

采用中性石墨表面、发丝分隔和单一琥珀强调色，去除旧蓝黑辉光与指针追光；新增跟随系统的自动 / 深色 / 浅色外观。重排页头、判断与主图、预案卡和持仓表单，提升文字对比度与移动端触控；主图和备用 K 线随主题及涨跌偏好换色。业务逻辑、风险阈值、记录格式和回测基线不变，33 项离线测试通过。设计说明见 [UI_APPLE_REFRESH.md](docs/UI_APPLE_REFRESH.md)。

## v0.4.0：快速报价与交互图表

报价独立每 1 秒请求（可选 1 / 3 / 5 秒），结构每 10 秒检查，ETF 等背景源异步加载，慢背景源不会阻塞报价或核心结构。显示报价时间、结构更新时间及请求耗时；旧报价和乱序响应不覆盖新数据。主图接入本地固定版本的 Lightweight Charts，支持 15m / 1H / 4H、缩放、十字线和实时价格线；Lucide 统一图标。说明、性能样本和组件许可见 [LIVE_DATA_AND_COMPONENTS.md](docs/LIVE_DATA_AND_COMPONENTS.md)。

## v0.3.0：工作台界面重设计

采用 Apple 交互原则重排为石墨色工作台：桌面侧栏、手机底部导航、判断与结构图并排、可展开条件的预案卡片，以及独立的风险复核面板。保留现有成本与风控规则，未接入自动交易。设计取舍、文件入口和验收方式见 [UI_REDESIGN.md](docs/UI_REDESIGN.md)。

## v0.2.0：从提示词中落地交易纪律

已加入已收盘确认、日内周期分工、成本 / 净 RR、账户风险复核和浏览器判断记录。面板始终保持研究 / 模拟状态，不再因实时触价显示“可以追多 / 做空”。完整筛选结果、公式与未实现部分见 [TRADING_DISCIPLINE.md](docs/TRADING_DISCIPLINE.md)。

## 快速启动

Node.js >=18，服务端零第三方依赖；前端组件随仓库固定版本保存，无需安装或构建：

```powershell
node server.js
# 浏览器打开 http://127.0.0.1:8770
```

自定义端口：

```powershell
$env:PORT = '9000'
node server.js
```

默认监听 `127.0.0.1`。需要局域网访问时设置 `$env:HOST = '0.0.0.0'`；当前没有鉴权，不要直接开放公网。

### 网络代理

服务端直接调用全局 `fetch`，代码没有自行配置代理。仅设置 `HTTPS_PROXY` 是否生效取决于 Node 版本和启动参数，不能把它当作 Node 18+ 的统一行为。

本次本机 Node `v22.21.1` 的 `node --help` 提供 `--use-env-proxy`。若所用运行时也提供该选项，可以这样启动（端口改为自己的代理）：

```powershell
$env:HTTPS_PROXY = 'http://127.0.0.1:7897'
$env:HTTP_PROXY = $env:HTTPS_PROXY
$env:NO_PROXY = '127.0.0.1,localhost,::1'
node --use-env-proxy server.js
```

不支持该选项时，先选择支持的 Node 运行时或另行配置代理；网络失败时保留错误提示。

## 现有功能

- 行情、多周期指标、结构位聚类、条件方案与决策状态。
- 持仓监控、R 与仓位计算、到价提醒、提醒记录、涨跌配色偏好。
- 首屏紧凑 K 线、手机布局、键盘操作、部分数据失败降级。
- 前端默认每 1 秒请求报价，可选 1/3/5 秒；结构每 10 秒检查。隐藏标签暂停定时请求，回到页面立即刷新；提醒依赖页面持续打开。
- 持仓、提醒与研究判断保存在当前浏览器的 `localStorage`；研究记录可导出，没有服务器账本或跨设备同步。
- 单笔默认风险 0.5%、上限 1%，不加杠杆；成本假设可修改，第一目标净 RR 至少 2:1。账户风险资料须手动填写，空白不视为通过。

## 目录与文档

| 路径 | 内容 |
| --- | --- |
| `server.js` | HTTP、行情聚合、缓存、指标装配、点位与方案推导 |
| `lib/ta.js` | 纯指标函数 |
| `lib/market-review.js` | 已收盘、时效、日内方向、逐项确认与研究状态 |
| `public/risk.js` | 服务端与浏览器共用的成本 / 数量 / 风险审查 |
| `public/review-ui.js` | 交易前复核、冻结预案、浏览器判断记录与导出 |
| `public/workspace.js` / `public/workspace.css` | 主题切换、工作台布局、导航、动效与高对比度、原生复核面板与临界阻尼弹簧 |
| `public/box-theory.js` | 箱体识别、位置与量度目标；技术细节可选叠加层 |
| [docs/README.md](docs/README.md) | 文档导航：按用途快速找到公开文档 |
| [docs/UI_APPLE_REFRESH.md](docs/UI_APPLE_REFRESH.md) | Apple HIG 主题、排版与箱体说明 |
| `public/market-chart.js` / `public/quote-state.js` | 交互主图与报价时效 / 乱序保护 |
| `lib/background-feed.js` / `public/vendor/` | 非阻塞背景缓存与固定版本的前端组件 / 许可证 |
| `public/` | 页面、样式、渲染、持仓与提醒 |
| `tools/backtest.js` | 历史 K 线回测工具 |
| `data/*.json` | 已有回测结果快照 |
| [HANDOFF.md](HANDOFF.md) | 原始交接文档，保留历史判断与用户偏好 |
| [docs/CURRENT_STATE.md](docs/CURRENT_STATE.md) | 对照代码和 JSON 的核验补充；与旧文档冲突时先看这里 |
| [docs/ROADMAP.md](docs/ROADMAP.md) | 后续优化项及验收条件 |
| [docs/VERIFICATION.md](docs/VERIFICATION.md) | 本次检查结果与未验证范围 |
| [docs/archive/](docs/archive/) | 原始 ZIP、旧 README、文件 SHA-256 清单、跨设备来源包及融合清单 |

`HANDOFF.md` 中的行情、交易记录和策略评价均为历史材料，不表示实时行情或本次重新验证的结论。

## HTTP 接口

| 请求 | 行为 |
| --- | --- |
| `GET /api/health` | 健康状态与缓存条目数 |
| `GET /api/quote` | 轻量报价、交易所时间、fresh 状态与服务端耗时 |
| `GET /api/snapshot` | 行情、指标、点位、方案、决策、回测摘要 |
| `GET /api/chart?tf=15m` | 最近 160 根 K 线；支持 `15m`、`1H`、`4H` |

快照核心行情不可用时返回 502；部分上游失败通过 `errors[]` 显示；未捕获异常返回 500。

## 检查与回测

```powershell
npm run check
npm test
```

以上检查无需联网；GitHub Actions 按相同命令运行。实时接口需要联网，基础检查通过不代表外部数据源一定可用。

回测需要访问 OKX，并会写入结果文件；建议指定新文件，避免覆盖已有基线：

```powershell
$env:BAR = '1H'
$env:PAGES = '60'
$env:STOP_PCT = '0.016'
$env:MAXHOLD = '96'
$env:OUT = 'validation-new.json'
npm run backtest
```

`OUT` 是 `data/` 下的相对路径。现有回测仅近似验证做空规则骨架，并非完整页面策略的等价回放。历史快照 `data/validation.json` 的 174 个信号，1R 扣费净期望为 −0.022R、2R 为 +0.041R；保留页面对策略证据不足的说明。

## 持续维护

从本仓库建功能分支；改动前先阅读 `docs/CURRENT_STATE.md` 与 `docs/ROADMAP.md`，提交前运行检查，写清触发条件、行为变化和验证边界。原始资料归档与新增结果分开保存，避免把历史数字当作最新实测。

GitHub 仓库：https://github.com/wq-tgyf/eth-structure-desk （按用户最终选择公开）。本地维护目录以当前仓库根目录为准。上传与历史恢复说明见 [docs/GITHUB.md](docs/GITHUB.md)。
