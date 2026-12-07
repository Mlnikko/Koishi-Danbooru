# Koishi Danbooru

独立的 QQ 插画插件，支持随机抽图、标签搜索、反向标签和日榜定时群推送。需要 Node.js 20+、Koishi 4.18 和已连接的 QQ 适配器。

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

## 随机二次元图

QQ 私聊发 `/anime`，群聊先 @ 机器人再发 `/anime`。与支持带参数图片命令的 ChatGPT Bridge 一起启用时，也可以点帮助菜单里的「随机二次元图」。从 Danbooru 历年收录的 G（General）、S（Sensitive）、Q（Questionable）级插画中随机取图，并排除标有 AI 生成或 AI 辅助的作品。QQ 确认发图后，机器人另发图号、可用的画师信息及 Pixiv 作品编号或 X 帖文编号。[图库 API](https://danbooru.donmai.us/wiki_pages/help:api)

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

### 每日群日榜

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
