# Koishi Danbooru

精简、模块化的 Koishi Danbooru 插件，支持跨平台随机抽图、标签检索、标准 Koishi 子命令图库浏览、带类型声明的 `ctx.danbooru` 服务复用，以及 QQ 群每日评分日榜定时推送。需要 Node.js 20+ 和 Koishi 4.18+。

## 安装与快速上手

从 GitHub Actions 构建产物或 Release 获取安装包，在 Koishi 实例目录执行 `npm install koishi-plugin-danbooru`（或离线安装 `.tgz`）。

在 `koishi.yml` 中启用后即可开箱即用，无需配置 API 密钥或浏览器扩展：

```yaml
plugins:
  danbooru: {}
```

默认支持任意已连接的 Koishi 平台，直接发送 `danbooru`、`/danbooru`、`anime` 或 `/anime` 即可抽图（在群聊中遵循 Koishi 的前缀 / `@机器人` 规则）。

## 配置项

| 配置项 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `ratings` | `string[]` | `['g', 's', 'q']` | 允许展示的作品分级（`g`、`s`、`q`、`e`），设为 `[]` 暂停展示作品 |
| `excludedTags` | `string[]` | `['male_focus', 'yaoi', 'furry', 'monster_girl', 'monster_boy']` | 全局排除标签（正式标签名，省略 `-`），设为 `[]` 可清空 |
| `enableBrowse` | `boolean` | `true` | 是否注册图库浏览子命令（`posts`、`post`、`info`、`popular`、`artist`、`pool`、`wiki` 等） |
| `allowedUsers` | `string[]` | `[]` | 私聊用户 ID 白名单；留空（或填入 `['*']`）表示不限制 |
| `groupChat` | `boolean` | `true` | 是否允许群聊触发命令；设为 `false` 仅响应私聊 |
| `dailyPush` | `object[]` | `[]` | QQ 群每日评分日榜定时推送列表（仅 QQ 适配器），每群一行 |
| `dataDir` | `string` | `'data/danbooru'` | 日榜投放记录目录（相对 Koishi 的 `baseDir`） |

`dailyPush` 行字段：

| 字段 | 类型 | 默认值 | 必填 | 说明 |
| --- | --- | --- | --- | --- |
| `groupId` | `string` | — | 是 | 目标 QQ 群 openid（`channelId`，1～128 位字母、数字、`_`、`-`） |
| `time` | `string` | `'20:00'` | 否 | 每日投放时间，北京时间 `HH:mm`（24 小时制） |
| `count` | `number` | `3` | 否 | 每天最多投放张数（1～10 的整数） |
| `botId` | `string` | 留空 | 否 | 指定发送机器人的 `selfId`；多 QQ 机器人时必填 |

## 随机抽图与标签搜索

以下命令均支持用 `danbooru`、`/danbooru`、`anime` 或 `/anime` 触发，自动排除 AI 生成/辅助标签及 `excludedTags`，仅发送 `cdn.donmai.us` 上 5 MB 以内的 JPEG 或 PNG（预览图不可用或超限时自动回退尝试原图）：

| 发送 | 结果 |
| --- | --- |
| `/danbooru` | 按已启用的分级随机抽一张插画 |
| `/danbooru search 初音` / `/danbooru.search 初音` | 按关键词查找标签，回复最多 5 条抽图命令（自动跳过已排除标签） |
| `/danbooru hatsune_miku` | 抽带有 `hatsune_miku` 标签的插画 |
| `/danbooru hatsune_miku snow` | 抽同时带有两个标签的插画（重复标签自动去重） |
| `/danbooru hatsune_miku -snow` | 抽 `hatsune_miku` 并排除 `snow` |
| `/danbooru -comic -monochrome` | 排除标有 `comic` 或 `monochrome` 的作品 |

每条命令最多填写两个标签（正向与反向合计），固定 `excludedTags` 不占这两个名额。发送图片后，机器人会另发图号、可用画师信息及 Pixiv 作品编号或 X 帖文编号。[Danbooru API](https://danbooru.donmai.us/wiki_pages/help:api)

## 图库浏览子命令

启用 `enableBrowse`（默认开启）后，注册标准 Koishi 子命令 `danbooru.<子命令>`，天然兼容 `@koishijs/plugin-help` 与权限面板，同时支持空格简写（如 `/danbooru posts scenery --page 2` 或 `/danbooru.posts -p 2 scenery`）。发送 `/danbooru help` 可查看全部子命令：

| 功能 | 子命令与示例 |
| --- | --- |
| 搜索与计数 | `posts [搜索式]`（如 `/danbooru posts scenery`）、`count [搜索式]` |
| 按图号看图与资料 | `post 图号`、`info 图号`、`commentary 图号`（画师自述及翻译） |
| 热门榜单 | `popular [day\|week\|month] [日期]`、`viewed [日期]`、`hot [日期]` |
| 标签与关联 | `tags [关键词]`、`related 标签` |
| 画师 | `artists [关键词]`、`artist 编号` |
| 图集 | `pools [关键词]`、`pool 编号` |
| Wiki | `wiki 标题或编号`（自动规范化空格与大小写） |

列表每页检查 8 条，支持 `-p 2` 或 `--page 2` 翻页（最多 1000 页）；`posts` 在未显式指定 `rating:` 时自动附加当前分级过滤。只读元数据接口内置 60 秒内存缓存以减少 429 限流风险。

## QQ 群每日日榜

填写 `dailyPush` 后，到点按 Danbooru 美东日期取最近已结束的评分日榜，依原始名次检查前十张并沿用 `ratings`、AI 标签与 `excludedTags` 过滤，向目标 QQ 群主动发图（需机器人在线且目标群允许主动消息）：

- 启动或重启时若已过当天投放时间，会自动补跑；若 QQ 机器人尚未连线完成，会在上线事件触发后立即补推。
- 多群同时投放时自动去重复用榜单与图片下载；历史记录目录默认自动清理 14 天前的旧日期目录。
- 已提交给 QQ 但回执不明确的图片保留名额避免重发；图库或上传暂时失败后 5 分钟重试，QQ 确认拒绝采用指数退避（最长 2 小时）。

## 作为 Koishi 服务复用

本插件向 Koishi 注册名为 `danbooru` 的服务（附带 [`index.d.ts`](index.d.ts) 类型声明），服务方法统一返回未转义纯文本或媒体对象（由调用方按目标平台决定转义方式）：

```ts
ctx.inject(['danbooru'], ({ danbooru }) => {
  // danbooru.config          -> { ratings, excludedTags, enableBrowse }
  // danbooru.tagNamePattern  -> 合法标签名正则
  // danbooru.isAllowed(post) -> 校验作品是否通过分级、AI 与排除标签过滤
  // danbooru.searchTags(kw)  -> 按关键词检索标签建议（纯文本）
  // danbooru.random(tags)    -> 随机抽取作品，返回 { bytes, mime, id, caption } 或提示文案
  // danbooru.browse(input)   -> 执行 posts / post / info / popular 等图库浏览命令
  // danbooru.getPost(id)     -> 获取已通过过滤的作品详情
  // danbooru.popular(...)    -> 获取热门榜单原始列表
  // danbooru.readArtwork(p)  -> 下载并校验单张作品图片
  // danbooru.lastClosedChart(ts) -> 计算美东最近已结束榜单日期
  // danbooru.formatError(err, allowSyntax?) -> 转换 Danbooru 查询错误为可读提示
});
```

## 模块结构与本地开发

- `index.cjs` / `index.d.ts`：插件入口、配置 Schema、标准 Koishi 命令与 `danbooru` 服务注册
- `gallery.cjs`：Danbooru HTTP 客户端、TTL 缓存、内容过滤、图片下载校验与榜单工具
- `draw.cjs`：随机抽图、标签补全搜索与命令执行编排
- `browse.cjs`：公开图库浏览子命令定义与解析（15 项高频子命令）
- `daily.cjs` / `state.cjs`：QQ 群定时日榜投放（含可插拔投递接口）与原子状态落盘

```bash
npm test                                    # 运行全部单元测试
npm pack --dry-run --ignore-scripts         # 预览发布包内文件清单
```
