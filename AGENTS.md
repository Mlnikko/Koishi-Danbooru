# Koishi Danbooru 开发指南

这是可独立安装的 Koishi 插件，运行时入口为 `index.cjs`，直接加载 CommonJS 源码。Bridge 和按钮菜单可通过 Koishi 指令或 `ctx.danbooru` 调用，无需引入相邻项目的内部模块。

## 按任务定位

| 改动 | 入口 | 优先运行 |
| --- | --- | --- |
| 配置、权限、别名、命令注册 | `index.cjs`、`src/config.cjs`、`src/commands/register.cjs` | `node --test test/config.test.cjs test/plugin.test.cjs` |
| 服务、结构化查询、类型 | `src/service.cjs`、`src/gallery/queries.cjs`、`index.d.ts` | `node --test test/service.test.cjs` |
| 抽图、标签建议、聊天回包 | `src/gallery/random.cjs`、`src/commands/draw.cjs`、`src/delivery/koishi.cjs` | `node --test test/plugin.test.cjs` |
| 浏览、详情、分页 | `src/commands/browse.cjs`、`src/gallery/queries.cjs` | `node --test test/browse.test.cjs test/plugin.test.cjs` |
| 网络、缓存、过滤、媒体、错误 | `src/gallery/`、`index.cjs` 中的 `galleryTransport` | `node --test test/gallery.test.cjs test/service.test.cjs` |
| QQ 投递、恢复和重试 | `src/daily/`、`src/delivery/qq.cjs` | `node --test test/daily.test.cjs` |
| 包内容、兼容范围、类型消费 | `package.json`、`package-lock.json`、`scripts/`、`.github/workflows/release.yml` | `node --test test/release.test.cjs`、`npm run check` 和 `npm run check:package` |

根目录中五个旧模块保留导入兼容性，业务改动放在 `src/`。按需阅读 [架构](docs/architecture.md)、[服务契约](docs/api.md) 与 [扩展步骤](docs/extending.md)。涉及公开行为时同步[更新记录](docs/changelog.md)，准备发布时使用[发布检查清单](RELEASING.md)。

## 修改时保留的行为

- **指令**　根命令不声明位置参数，Koishi 才会继续解析空格子命令。未匹配的参数用于抽图。新增浏览功能时在 `src/commands/browse.cjs` 的 `command()` 表登记一次，注册和帮助由该表产生。模板中的后续指令跟随当前会话前缀。避免在根命令里直接调用子命令逻辑，否则会跳过权限和帮助检查。
- **分页**　聊天页码由 Koishi 的 `argv.options.page` 提供，缺省显式传 1。只有服务入口需要从查询文本提取页码。回归覆盖点号、空格、别名、前后置 `-p` 和 `--page`、重复页码、`-h`、`-highres` 和 `-pink_hair`。测试权限时给会话附加用户记录，同时断言被拒绝时图库请求数为零。
- **服务**　服务返回原始文本或数据，命令层负责 Koishi 转义。调用方负责鉴权。`popular()` 返回未经筛选的榜单副本，`getPost()` 重新核对公开可见性。改配置或服务时同步 Schema、类型、`docs/api.md` 和 README，区分省略值与显式空数组。
- **网络**　新请求传递当前实例的 `client` 和剩余时限，从命令层调用 `q.api`，查询层通过 `getJson` 校验成功后再写缓存。随机抽图和作品详情不复用缓存。保留 CDN 白名单、禁止跳转、JPEG/PNG 容器与尺寸检查、5,000,000 字节流式上限。作品标签缺失时即使排除列表为空也应过滤。卸载时取消在途请求，避免旧实例再发图或文字。
- **日榜**　北京时间决定投放日，美东日期决定榜单。保留原始排名。提交前在 `daily/<群号>/<投放日>/<序号>.json` 原子占位，等待回执的记录包含 `id` 与 `pendingUntil`。明确拒绝释放名额，成功和未知回执保留图号。读取旧数字记录和 `done` 的兼容性需要测试。改投递接口时检查上传中卸载、等待回执时重载、断线重连及跨重启防重。

## 验证

依赖未安装时运行 `npm ci --ignore-scripts`。`test/fixtures/` 提供合成的 JSON 和媒体样本。测试使用模拟图库、测试 Bot 和临时数据目录，无需真实账号。模拟 `ctx.on` 时保存每个事件的所有监听。业务代码会捕获部分异常，发送次数、警告和落盘内容应在业务调用返回后断言。

```sh
npm run check
npm run check:package
```

新增运行时文件后更新 `package.json` 的 `files`。CI 在 Node 20 和 22 上运行测试，单独验证最低 Koishi 版本的配置、命令与服务，以及安装包的 TypeScript 消费者和隔离启动。交付时注明实际验证范围、配置变化和旧数据兼容性。
