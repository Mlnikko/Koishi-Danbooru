# 扩展与验证指南

本页的开发命令在源码仓库根目录执行。npm 安装包包含运行时、声明和用户文档，不含开发脚本或测试样本。

从 [架构](architecture.md) 找到改动边界，先用 [服务 API](api.md) 判断是否已有可复用能力。Bridge、菜单或开发者工具需要展示图库数据时，优先在各自插件中依赖 `danbooru` 服务。图库插件保持独立安装。

## 新增一个只读查询

1. 在 `test/fixtures/` 添加最小脱敏样本。`gallery.json` 提供作品、画师和图集，`media.json` 提供单像素 JPEG 与 PNG 的 Base64 数据。测试中模拟 `fetch`，不要依赖站点在线或真实账号。
2. 在 `src/gallery/queries.cjs` 中选择对应的服务分组。先验证调用参数，传递实例的 `client` 和同一截止时间。向 `getJson` 传入 `validate` 和 `label`。列表要检查每行，按 ID 获取的详情要核对 ID。
3. 新增作品列表时沿用 `pageOf`、`postItem` 和 `browsableArtwork`。先计算原始名次，随后过滤。下载复用 `readArtwork`，不要把用户输入作为媒体地址。
4. 在 `index.d.ts` 和 [服务文档](api.md) 补齐输入、输出和失败行为。`src/service.cjs` 自动导出查询方法分组。若新增旧接口的兼容包装，单独测试返回值。
5. 运行 `node --test test/service.test.cjs test/browse.test.cjs`。覆盖参数错误零请求、正常结果、缺失、过滤、上游返回错误结构后可恢复，以及修改返回值不影响后续调用。

## 新增聊天命令或配置

浏览命令在 `src/commands/browse.cjs` 的 `command()` 表登记。必填文本传入 `Boolean` 校验，正整数编号用 `isId`，可选文本省略校验器。帮助文案只负责展示。处理函数从 `q.api` 读取数据，回复里使用 `q.root` 拼接命令。不要在抽图处理函数中直接执行子命令，以免绕过 Koishi 的权限检查。

用 `test/plugin.test.cjs` 的测试 Bot 运行空格、点号、别名、自定义前缀和帮助，验证未授权访问的图库请求数为零。分页同时检查前后置选项、重复页码、负标签和引号。需要新增配置时，在 `src/config.cjs` 的对应分组定义 Schema，沿用扁平字段。同步 `resolveConfig`、入口传参、声明、README 和 `test/config.test.cjs`。覆盖显式 `false` 和空数组。

## 新增日榜投递平台

当前用户配置只支持 QQ 群。若要接入其他平台，在 `src/delivery/` 增加单独的实现，并参考 `src/daily/scheduler.cjs` 顶部接口说明。可先通过 `startDailyPush` 的 `options.deliverer` 注入测试实现。

| 方法 | 要点 |
| --- | --- |
| `matchesBot(bot, row)` | 可选。只唤醒匹配当前计划的上线事件 |
| `resolveTarget(ctx, row)` | 检查机器人、目标和 Koishi 作用域。离线错误标记 `offline: true` |
| `upload(target, image, id)` | 只上传。无法支持的图片返回 `undefined`，临时错误抛出异常 |
| `send(target, groupId, content, media, rank)` | 成功需确认回执。只有明确拒绝才设置 `rejected: true`，其余失败保留名额 |

发送超时应短于 `reservationMs`。接入多平台配置前需要区分平台、机器人和目标的状态路径，并为现有 QQ 记录保留兼容读取。用 `node --test test/daily.test.cjs` 检查上传时停用、回执期间重载、断线重连、未知回执、旧记录和跨日恢复。

## 合并前验证

修改公开行为后，同步 [README](../README.md)、[更新记录](changelog.md) 和相应的 API 示例。安装新版本前可在独立 Koishi 实例中按 README 的私聊示例检查，保持 `dailyPush: []`。

```sh
npm ci --ignore-scripts
npm run check
npm run check:package
```

`check` 检查 CommonJS 语法、包与锁文件、TypeScript 消费者并运行全部离线测试。`check:package` 创建实际安装包，在临时目录安装、编译消费者并启动和停止 Koishi。npm 优先读缓存，缺少依赖时需要访问注册表。传入 `npm run check:package -- dist` 可保留已验证的安装包。新增运行时目录后检查 `package.json` 的 `files` 与 `npm pack --dry-run --ignore-scripts`。
