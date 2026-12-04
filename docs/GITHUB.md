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

本机 `E:\ETH` 的 `origin` 指向上述仓库。下一次通过本机 Git 推送时应使用有该仓库写权限的账号；GitHub 插件与本机 Git 的登录状态独立。

原始 ZIP、HANDOFF、旧 README 与 SHA-256 清单按原件归档。`dsh-migrate/`、`tmp-asar/` 是用户工作区额外目录，不属于上传清单。
