# Koishi Danbooru

独立的 QQ 插画插件，支持随机抽图、日榜定时群推送，以及 Danbooru 的公开作品、标签、画师、图集和榜单查询。需要 Node.js 20+、Koishi 4.18 和已连接的 QQ 适配器。

## 安装与迁移

从 GitHub Actions 的构建产物或版本 Release 获取安装包，在 Koishi 实例目录执行 `npm install /路径/koishi-plugin-danbooru-0.1.0.tgz`。发布至 npm 后也可以通过插件市场搜索 `danbooru`。

从旧版 `qq-image-draw` 迁移时，先在旧插件中设置 `enableAnime: false`，再启用 `danbooru`。将抽图用的 `allowedUsers`、`groupChat`、`animeExcludedTags` 和已有的 `animeDailyPush` 配置复制到新插件下。已有投放记录时将 `dataDir` 指向原来的目录。Coser 仍由旧插件提供。

## 单独启用

在 Koishi 实例安装本包和 QQ 适配器，在实例的 `koishi.yml` 中启用插件。以下配置允许指定账号在私聊抽图，也允许群成员 @ 机器人后抽图。

```yaml
plugins:
  danbooru:
    allowedUsers: ['替换为你的 QQ openid']
    groupChat: true
```

`allowedUsers` 默认为空数组，填入 `['*']` 可开放私聊。`groupChat` 默认为 `false`。

## 作品分级

在 Koishi 控制台的 `danbooru` 插件设置中，勾选 `animeAllowedRatings` 允许展示的分级并保存。四项可自由组合，默认勾选 G（General）、S（Sensitive）、Q（Questionable）。勾选 E（Explicit）可让该级作品参与抽图、作品浏览、榜单和定时群推送。其他排除标签仍然生效。发送 `/anime --help` 可查看当前启用的分级。

在 YAML 中使用小写字母，例如 `animeAllowedRatings: [g, s]` 只展示 G 和 S。设为 `[]` 会暂停展示作品和定时发图，标签、Wiki 与站点计数仍可查询。

## 随机二次元图

QQ 私聊发 `/anime`，群聊先 @ 机器人再发 `/anime`。与支持带参数图片命令的 ChatGPT Bridge 一起启用时，也可以点帮助菜单里的「随机二次元图」。从 Danbooru 历年收录的插画中按已启用的分级随机取图，并排除标有 AI 生成或 AI 辅助的作品。QQ 确认发图后，机器人另发图号、可用的画师信息及 Pixiv 作品编号或 X 帖文编号。[图库 API](https://danbooru.donmai.us/wiki_pages/help:api)

| 发送 | 结果 |
| --- | --- |
| `/anime search 初音` | 按关键词查找标签，回复最多五条可复制的抽图命令。中文或日文名称的匹配取决于图库收录的别名 |
| `/anime hatsune_miku` | 随机抽一张带有初音未来标签的插画 |
| `/anime hatsune_miku snow` | 随机抽一张同时带有两个标签的插画。标签之间用空格分隔，标签名中的下划线照写 |
| `/anime hatsune_miku -snow` | 抽带有初音未来标签的插画，排除标有 `snow` 的作品 |
| `/anime -comic -monochrome` | 排除标有 `comic` 或 `monochrome` 的作品 |

命令和菜单按钮默认排除标有 `male_focus`、`yaoi`、`furry`、`monster_girl` 或 `monster_boy` 的作品。风景图和普通兽耳角色仍可抽到。

每条命令最多填写两个标签，正向和反向标签合计。固定排除项不占这两个名额。可在 `danbooru` 的 `animeExcludedTags` 中用自定义列表替换默认值，每项填写一个正式标签名并省略减号。设为 `[]` 可清空这份列表。

插件单独运行即可搜索和抽图，无需配置 API 密钥或浏览器扩展。搭配主桥时，搜索和标签抽图需要主桥支持带参数的图片命令。在插件设置中将 `enableAnime` 设为 `false` 可关闭该命令和按钮。

## 用自然语言找图

同时启用支持自然语言图片操作的 Bridge 和本插件，在聊天模式下私聊机器人，或在群里 @ 它。每条图库请求都以 `图库` 开头，包括续抽和引用追问。前缀可以紧接正文，也可以用空格、中文冒号或英文冒号分隔。只发 `图库` 可查看示例。

| 可以这样说 | 机器人会做什么 |
| --- | --- |
| 图库 来张二次元图 | 直接抽一张符合当前过滤设置的插画 |
| 图库随机给我一张初音图，不要下雪的 | 请当前网页聊天模型提取角色和排除条件，然后按标签找图 |
| 图库 再来一张 | 沿用你在当前聊天里最近一次抽图的标签 |
| 图库 最近一期日榜前三发来看看 | 按原始名次发最近已结束的评分日榜，通过过滤的作品才会展示 |
| 图库 看看最近一期日榜前十的排名 | 列出符合条件的作品和图号 |
| 图库 这张是谁画的？ | 查询引用的机器人图片、明确的 Danbooru 图号，或你刚收到的单张作品 |

正反标签合计最多两个。每次查询日榜最多查看前十名，受 QQ 单条消息回复次数限制，最多发四张图片，其余作品列出图号。最近一次抽图和图片引用记录在内存中保存 15 分钟。定时推送仍在插件设置里配置。

## 公开图库 API 和命令

发送 `/anime --help` 可在 QQ 中查看命令。比如先发 `/anime --posts scenery rating:g`，复制结果中的 `/anime --post 图号` 收图，或用 `/anime --info 图号` 查看尺寸、标签和出处。以下命令也可从支持参数的 ChatGPT Bridge 调用。

下表中的命令都接在 `/anime` 后。接口均为 Danbooru 的匿名 GET 请求，路径统一省略 `.json` 后缀。[官方 API 说明](https://danbooru.donmai.us/wiki_pages/help:api) · [官方路由](https://github.com/danbooru/danbooru/blob/master/config/routes.rb)

| 功能 | 命令与示例 | API 路径 |
| --- | --- | --- |
| 随机作品、标签补全 | `/anime`、`/anime snow -comic`、`/anime search 初音` | `/posts/random`、`/autocomplete` |
| 搜索、计数 | `--posts scenery rating:g`、`--count hatsune_miku`。搜索式可留空，支持站点对匿名用户开放的标签和元标签，如 `pixiv_id:作品号`、`parent:图号`、`user:用户名` | `/posts`、`/counts/posts` |
| 按图号发图、作品详情 | `--post 图号`、`--info 图号`。资料包含分级、评分、收藏数、标签和来源 | `/posts/:id` |
| 作品附属资料 | `--commentary 图号` 看画师原文及已有翻译，`--notes 图号` 看图内注释，`--comments 图号` 看站内评论 | `/posts/:id/artist_commentary`、`/notes`、`/comments` |
| 作品活动 | `--events 图号`、`--replacements 图号`、`--votes 图号`、`--favorited-by 图号` 查事件、换源、公开评分和收藏记录 | `/post_events`、`/post_replacements`、`/post_votes`、`/favorites` |
| 媒体资料 | `--media 图号` 查看格式、大小、尺寸和部分文件元数据，`--ai-tags 图号` 查看站点预测的标签及得分 | 作品的 `media_asset`、`/media_metadata`、`/ai_tags` |
| 评分榜、浏览榜 | `--popular week 2026-12-05`、`--viewed 2026-12-05`。评分榜可选 `day`、`week`、`month`，默认日榜。省略日期时用美东最近已结束的一天 | `/explore/posts/popular`、`/explore/posts/viewed` |
| 搜索趋势 | `--hot 2026-12-05` 查当日热搜，`--missed` 查当前经常搜不到结果的词 | `/explore/posts/searches`、`/explore/posts/missed_searches` |
| 标签词典与关系 | `--tags *miku*` 查分类和收录数，`--related scenery` 查共现标签，`--aliases scenery`、`--implies cat_ears` 查两端匹配的生效别名和蕴含关系 | `/tags`、`/related_tag`、`/tag_aliases`、`/tag_implications` |
| Wiki | `--wikis scenery` 搜标题或正文，`--wiki scenery` 或 `--wiki 编号` 看摘要及原文链接，`--wiki-links scenery` 查引用该词条的 Wiki | `/wiki_pages`、`/wiki_pages/:id`、`/dtext_links` |
| 画师 | `--artists kantoku` 按名字、别名或主页 URL 查画师，`--artist 编号` 看别名和有效主页，再用回复中的命令查作品 | `/artists`、`/artists/:id`、`/artist_urls` |
| 图集与公开收藏夹 | `--pools scenery`、`--groups scenery` 搜名称，`--pool 编号`、`--group 编号` 按收藏顺序列作品 | `/pools`、`/favorite_groups` 及各自的 `/:id`，再用 `/posts` 的 `ordpool:`、`ordfavgroup:` |
| 用户与公开收藏 | `--users *evazion*` 查用户名，`--favorites 用户名` 浏览该用户公开的收藏 | `/users`、`/favorites` |
| 编辑历史 | `--history 类型 编号`。类型 `post`、`notes`、`commentary` 使用图号，`tag`、`pool`、`artist`、`wiki` 使用对应的记录编号 | `/post_versions`、`/note_versions`、`/artist_commentary_versions`、`/tag_versions`、`/pool_versions`、`/artist_versions`、`/wiki_page_versions` |

列表每页检查 8 条，可用 `--page 2` 翻页，例如 `/anime --posts scenery --page 2`。作品列表保留原顺序和榜单名次，一页也可能全部被过滤。按图号发图、查作品资料及附属记录，均按 `animeAllowedRatings`、AI 标签和配置的排除标签筛选。视频等格式可查资料，QQ 发图支持 5 MB 以内的 JPEG 和 PNG。`--count` 和标签收录数显示站点统计，数值可能包含本地过滤的作品。

`/source.json` 来源解析和 `/iqdb_queries.json` 相似图搜索需要登录。作品已有的来源可直接用 `--info` 查看。账号写入操作（如收藏、投票、投稿）也需要相应权限。[来源解析权限](https://github.com/danbooru/danbooru/blob/master/app/policies/source_policy.rb) · [IQDB 权限](https://github.com/danbooru/danbooru/blob/master/app/policies/iqdb_client_policy.rb)

## 每日群日榜

在 Koishi 控制台的 `danbooru` 插件中填写 `animeDailyPush`，每群一行。填写 QQ 适配器的群 openid（`channelId`）、北京时间和每天最多投放的张数（1～10）。时间默认 `20:00`，张数默认 3。匹配多个 QQ 机器人时用 `botId` 指定发送账号的 `selfId`。空表关闭定时投放，关闭 `enableAnime` 也会停用。发图需机器人在线，目标群允许该机器人主动发消息。

```yaml
plugins:
  danbooru:
    animeDailyPush:
      - groupId: '替换为群openid'
        time: '09:30'
        count: 3
```

到点按图库的美东日期取最近一个已结束的评分日榜，依原始名次检查前十张，沿用随机抽图的分级、AI 标签和 `animeExcludedTags` 过滤。合格图不足时按实际数量发送。每张图附榜单日期、原始名次和出处。[Danbooru 热门榜](https://danbooru.donmai.us/explore/posts/popular)

首次启用或重启时，若已过当天投放时间，会补跑当天的计划。投放记录保存在 `dataDir/anime-daily/`。图库或上传暂时失败后会重试，已提交给 QQ 但回执不明确的图片会占用一个名额，避免重发。

## 自动发布

推送到 `main`、发起 PR 或手动运行 **Test and release** 会执行测试，并把打包及隔离安装验收过的 npm tarball 保存为工作流产物。正式发布时同步更新 `package.json` 和锁文件，将提交合并到 `main` 后推送匹配包版本的标签（例如 `v0.1.0`）。工作流为该标签创建 GitHub Release，并向 npm 发布同一份 tarball。

在 npm 为 `koishi-plugin-danbooru` 的 Trusted Publisher 填写 GitHub 用户 `Mlnikko`、仓库 `Koishi-Danbooru`、工作流 `release.yml`，允许 `npm publish`，环境名留空。首次发包若尚未建立信任，可在仓库 Actions secrets 中设置有该包发布权限且允许 CI 发布的 `NPM_TOKEN`。完成 OIDC 绑定后可移除该 secret。[npm 可信发布说明](https://docs.npmjs.com/trusted-publishers/)
