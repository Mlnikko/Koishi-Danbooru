# 发布检查清单

适用于源码仓库。先读 [更新记录](docs/changelog.md) 和 [工作流](.github/workflows/release.yml)。本地检查不需要 npm 发布令牌或真实 QQ 账号。

## 准备候选版本

- [ ] 用 `git status --short --untracked-files=all` 检查新增文件。`src/`、`scripts/`、`test/fixtures/` 和文档必须进入候选提交。仅有本地打包成功无法证明 CI 检出后文件齐全。
- [ ] 对照 `src/config.cjs`、`index.d.ts`、README 和 `docs/api.md` 检查默认值、空数组语义和服务行为。在更新记录中写明版本号和发布日期，更新 README 的升级提示。
- [ ] 对照已有 Git 标签、GitHub Release 和 npm 版本列表，选择未使用的版本。查询失败时先恢复访问，避免把网络或认证错误当作版本不存在。
- [ ] 确认版本后，在仓库根目录用 `npm version <版本号> --no-git-tag-version --ignore-scripts` 同步 `package.json` 和 `package-lock.json`。核对锁文件顶层与 `packages[""]` 两处版本。

```sh
git status --short --untracked-files=all
git tag --list 'v*'
npm view koishi-plugin-danbooru versions --json --registry=https://registry.npmjs.org/
git diff --check
git diff --cached --check
```

## 从候选提交验证

- [ ] 在干净检出中运行下列命令。检查 `.tgz` 包含入口、类型声明、兼容模块、`src/`、用户文档与许可证，并排除测试、脚本、投放数据、令牌、私有配置和旧安装包。
- [ ] 确认 Node 20 和 22 的测试结果。CI 另在 Node 20 验证 Koishi 4.18.0，在 Node 22 验证实际安装包和 TypeScript 消费者。
- [ ] 用模拟图库确认命令权限、负标签、分页、空分级、旧服务、日榜恢复和重载取消。若在真实测试实例验收，先关闭主动投放。测试群投递应单独授权并记录回执。

```sh
npm ci --ignore-scripts
npm run check
npm pack --dry-run --ignore-scripts
npm run check:package -- dist/candidate
```

## 发布与核对

推送 `v*` 标签会触发发布。手动触发工作流可运行检查，不执行 npm 发布和 GitHub Release 创建。

- [ ] 检查完成后确认候选提交已包含在 `origin/main`，标签为 `v` 加精确版本号，且指向该提交。完成发布授权后再推送新标签。保留旧标签。
- [ ] 确认矩阵通过，取出本次 `danbooru-package` 构建产物里的 `.tgz`。发布和复查都使用这一个文件。在本机重新打包可能得到不同的压缩字节。
- [ ] 逐一比对 CI 产物、npm `dist.integrity` 与 GitHub Release 附件。`scripts/release.cjs` 核对标签、安装包内的名称和版本。查询明确返回 404 才执行创建，已存在时也必须通过相同的完整性检查。创建后只重试查询，不重复写入。GitHub Release 任务还会下载附件并重新计算 SHA-512。
- [ ] 若任一下载、查询或校验失败，暂停分发并检查对应任务日志。暂时性错误恢复后可重跑失败的任务，复用同一次运行中的 `danbooru-package`。若已公开的 npm 包与预期不同，修正原因后使用新版本。

在候选提交的仓库根目录，下载并解压 CI 产物，按实际路径替换下面命令中的 `candidate.tgz`。对 GitHub Release 下载的文件再执行一次散列命令。两个结果都应与 npm 的 `sha512-…` 完全一致。

```sh
VERSION="$(node -p "require('./package.json').version")"
npm view "koishi-plugin-danbooru@$VERSION" dist.integrity --registry=https://registry.npmjs.org/
node -e "const bytes = require('node:fs').readFileSync(process.argv[1]); console.log('sha512-' + require('node:crypto').createHash('sha512').update(bytes).digest('base64'))" candidate.tgz
```
