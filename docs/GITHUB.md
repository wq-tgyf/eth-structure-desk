# GitHub 与历史恢复

远程仓库：https://github.com/wq-tgyf/eth-structure-desk

用户最终选择公开仓库。`main` 是本次 GitHub 导入后的维护分支；通过 GitHub 插件上传内容，首次导入建立新的提交链。原始 9 次提交与首轮整理提交没有伪装成新的远程历史，完整保存在 `archive/source-history.bundle` 中。

## 恢复原提交链

在项目根目录执行：

```powershell
git bundle verify docs/archive/source-history.bundle
git clone docs/archive/source-history.bundle recovered-eth-history
```

恢复出的 `main` 含 10 次提交，末次为 `991225682d1f7dc13259e072cec961d9c7e91f2b`。该 bundle 是独立完整历史，不依赖远端。它不含其自身或本次导入说明。

## 后续开发

```powershell
git clone https://github.com/wq-tgyf/eth-structure-desk.git
cd eth-structure-desk
git switch -c feat/your-change
npm run check
npm test
```

本机工作区的 `origin` 指向上述仓库。通过本机 Git 推送时应使用有该仓库写权限的账号；GitHub 插件与本机 Git 的登录状态独立。

原始 ZIP、HANDOFF、旧 README 与 SHA-256 清单按原件或本机资料区保存。`dsh-migrate/`、`tmp-asar/` 等额外目录不属于上传清单。

## 公开仓库边界（2026-12-18 整理）

- 公开内容：程序源码、离线测试、可复现的基线数据、公开说明文档与历史归档。
- 只留本机：个人持仓与成交复盘、顾问长期记忆、原始跨设备压缩包、验收截图、Playwright 调试记录、系统清理日志。这些路径由本机 `.git/info/exclude` 与 `.gitignore` 排除。
- 文档语言统一中文；英文只保留协议名、代码标识符、文件名、命令与组件名。

## 仓库内容说明

- 公开目录保留程序源码、离线测试、可复现基线数据、公开说明文档与历史归档。
- 本机个人资料与验收产物不进入公开仓库：个人持仓复盘、顾问长期记忆、原始跨设备压缩包。对应忽略规则位于 `.gitignore` 与本机 `.git/info/exclude`。
- 文档统一中文；代码、命令、协议名、组件名称保留英文原文。
