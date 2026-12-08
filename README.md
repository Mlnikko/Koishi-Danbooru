# Koishi Danbooru

精简、模块化的 Koishi Danbooru 插件，支持跨平台随机抽图、标签检索、公开图库浏览、标准 Koishi 服务复用，以及 QQ 群每日评分日榜定时推送。需要 Node.js 20+ 和 Koishi 4.18+。

## 安装与快速上手

从 GitHub Actions 构建产物或 Release 获取安装包，在 Koishi 实例目录执行 `npm install /路径/koishi-plugin-danbooru-0.1.1.tgz`（发布至 npm 后可在插件市场搜索 `danbooru`）。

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
| `enableBrowse` | `boolean` | `true` | 是否启用 `--posts` / `--post` / `--info` / `--popular` 等浏览选项 |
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
| `/danbooru search 初音` | 按关键词查找标签，回复最多 5 条抽图命令（自动跳过已排除标签） |
| `/danbooru hatsune_miku` | 抽带有 `hatsune_miku` 标签的插画 |
| `/danbooru hatsune_miku snow` | 抽同时带有两个标签的插画（重复标签自动去重） |
| `/danbooru hatsune_miku -snow` | 抽 `hatsune_miku` 并排除 `snow` |
| `/danbooru -comic -monochrome` | 排除标有 `comic` 或 `monochrome` 的作品 |

每条命令最多填写两个标签（正向与反向合计），固定 `excludedTags` 不占这两个名额。发送图片后，机器人会另发图号、可用画师信息及 Pixiv 作品编号或 X 帖文编号。[Danbooru API](https://danbooru.donmai.us/wiki_pages/help:api)

## 图库浏览命令

启用 `enableBrowse`（默认开启）后，可在 `/danbooru`（或 `/anime`）后附加选项浏览 Danbooru 公开数据。发送 `/danbooru --help` 可查看当前启用的分级与完整选项列表：

| 功能 | 选项与示例 |
| --- | --- |
| 搜索与计数 | `--posts [搜索式]`（如 `--posts scenery rating:g`）、`--count [搜索式]` |
| 按图号看图与资料 | `--post 图号`、`--info 图号`、`--commentary 图号`（画师自述及翻译） |
| 热门榜单 | `--popular [day\|week\|month] [日期]`、`--viewed [日期]`、`--hot [日期]` |
| 标签与关联 | `--tags [关键词]`、`--related 标签` |
| 画师 | `--artists [关键词]`、`--artist 编号` |
| 图集 | `--pools [关键词]`、`--pool 编号` |
| Wiki | `--wiki 标题或编号`（自动规范化空格与大小写） |

列表每页检查 8 条，可用 `--page 2` 翻页（最多 1000 页）。`ratings` 设为 `[]` 时，作品抽图、作品查询、榜单和定时发图会直接暂停（不发请求），而 `/danbooru search`、`--count`、`--hot`、`--tags`、`--related`、`--artists`、`--artist`、`--pools` 与 `--wiki` 仍可查询。

## QQ 群每日日榜

填写 `dailyPush` 后，到点按 Danbooru 美东日期取最近已结束的评分日榜，依原始名次检查前十张并沿用 `ratings`、AI 标签与 `excludedTags` 过滤，向目标 QQ 群主动发图（需机器人在线且目标群允许主动消息）：

```yaml
plugins:
  danbooru:
    dailyPush:
      - groupId: '替换为群openid'
        time: '09:30'
        count: 3
```

- 启动或重启时若已过当天投放时间，会自动补跑；若 QQ 机器人尚未连线完成，会在上线事件触发后立即补推。
- 投放记录保存在 `dataDir/daily/<groupId>/<日期>/`；单图超过适配器 `uploadThreshold`（默认 3 MB）时自动走分片上传。
- 已提交给 QQ 但回执不明确的图片会保留名额避免重发；图库或上传暂时失败后 5 分钟重试。

## 作为 Koishi 服务复用

本插件向 Koishi 注册名为 `danbooru` 的服务（`package.json` 声明 `koishi.service.implements: ['danbooru']`），自动套用当前配置的分级与排除标签。其他插件可通过 `ctx.inject(['danbooru'], ...)` 按需复用：

```js
ctx.inject(['danbooru'], ({ danbooru }) => {
  // danbooru.config          -> { ratings, excludedTags, enableBrowse }
  // danbooru.tagNamePattern  -> 合法标签名正则
  // danbooru.isAllowed(post) -> 校验作品是否通过分级、AI 与排除标签过滤
  // danbooru.searchTags(kw)  -> 按关键词检索标签建议
  // danbooru.random(tags)    -> 随机抽取作品，返回 { bytes, mime, id, caption } 或提示文案
  // danbooru.browse(input)   -> 执行 --posts / --post / --info / --popular 等图库命令
  // danbooru.getPost(id)     -> 获取已通过过滤的作品详情
  // danbooru.popular(...)    -> 获取热门榜单原始列表
  // danbooru.readArtwork(p)  -> 下载并校验单张作品图片
  // danbooru.lastClosedChart(ts) -> 计算美东最近已结束榜单日期
  // danbooru.formatError(err, allowSyntax?) -> 转换 Danbooru 查询错误为可读提示
});
```

## 模块结构与本地开发

插件采用纯 CommonJS（`.cjs`）与 Node 原生测试运行器编写，职责清晰、无编译步骤：

- `index.cjs`：插件入口、配置 Schema、标准 Koishi 命令与 `danbooru` 服务注册
- `gallery.cjs`：Danbooru HTTP 客户端、内容过滤、图片下载校验与榜单工具
- `draw.cjs`：随机抽图、标签补全搜索与命令执行编排
- `browse.cjs`：精简公开图库浏览命令模块（15 项高频选项）
- `daily.cjs` / `state.cjs`：QQ 群定时日榜投放与原子状态落盘

```bash
npm test                                    # 运行全部单元测试
npm pack --dry-run --ignore-scripts         # 预览发布包内文件清单
```

## 自动发布

推送到 `main`、发起 PR 或手动运行 **Test and release** 会在 **Node 20 与 Node 22** 上执行测试，并在 Node 22 上把打包及隔离安装验收过的 npm tarball 保存为工作流产物。正式发布时确保 `package.json` 和 `package-lock.json` 版本一致，合并至 `main` 后推送对应标签（如 `v0.1.1`），工作流会自动创建 GitHub Release 并向 npm 发布。

在 npm 为 `koishi-plugin-danbooru` 配置 Trusted Publisher（GitHub 用户 `Mlnikko`、仓库 `Koishi-Danbooru`、工作流 `release.yml`，环境名留空）。**首次发包前**因包尚未在 npm 注册，可先在本地手动执行一次 `npm publish`（或临时在仓库 Actions secrets 配置 `NPM_TOKEN`），完成首次发布并绑定 OIDC 后即可移除 `NPM_TOKEN`。[npm 可信发布说明](https://docs.npmjs.com/trusted-publishers/)
