# Koishi Danbooru

独立的 Koishi 插件。可以在聊天中随机抽图、查标签、按图号查看作品、浏览画师和图集，也可以通过 `ctx.danbooru` 给 Bridge 或其他插件提供图库数据。聊天命令使用 Koishi 的消息接口，定时日榜目前只支持 QQ 群。

[更新与升级说明](docs/changelog.md) · [服务 API](docs/api.md) · [架构](docs/architecture.md) · [扩展与测试](docs/extending.md)

> 从 `0.1.3` 升级到 `0.1.4` 可沿用原配置。请复查子命令权限，保留 QQ 日榜的投放记录。Bridge 或菜单开发者可继续使用旧服务，也可以按[升级说明](docs/changelog.md)切换到分组 API。

## 安装与验证

需要 Node.js 20 或更高版本、Koishi `^4.18.0` 和能访问图库及图片 CDN 的网络。插件使用匿名查询，无需图库密钥。使用 Koishi 的 `http` 服务时会沿用宿主 HTTP 配置，未提供该服务时使用 Node.js `fetch`。

在 Koishi 实例目录安装 npm 已发布版。

```sh
npm install koishi-plugin-danbooru
```

如需试用本仓库的改动，在**源码目录**执行以下命令。通过验证的 `.tgz` 会保存在 `dist/preview/`。将该文件复制到 Koishi 实例目录，再用 `npm install ./实际文件名.tgz` 安装。预览包可能与已发布版同名，请分开存放。

```sh
npm ci --ignore-scripts
npm run check
npm run check:package -- dist/preview
```

在 Koishi 控制台启用插件，或把 `danbooru` 合并到现有 `koishi.yml` 的 `plugins` 下。以下示例将展示范围限制到 G 级作品，关闭群聊命令和日榜，适合先在私聊验证。

```yaml
plugins:
  danbooru:
    ratings: ['g']
    groupChat: false
    dailyPush: []
```

先发 `/danbooru help` 检查命令注册，再发 `/danbooru posts scenery` 检查图库连接。选取列表中的图号执行 `/danbooru post 图号`，可同时验证下载和平台发图能力。

**默认配置与上例不同。** 使用 `danbooru: {}` 时允许群聊和所有私聊用户，允许 G、S、Q 级作品，日榜关闭。作品分级不约束 Wiki、热搜、标签、画师资料等独立文本。面向群聊使用时，请根据群规设置分级和 Koishi 作用域。

## 聊天命令

以下示例使用 `/`。群聊需遵守宿主的命令前缀和 @ 规则，例如前缀为 `!` 时发送 `!danbooru posts scenery`。默认别名为 `anime`。空格和点号写法共用权限检查，`/danbooru posts scenery -p 2` 与 `/danbooru.posts --page 2 scenery` 等价。

| 目的 | 示例 | 行为 |
| --- | --- | --- |
| 随机抽图 | `/danbooru` | 从允许的作品中尝试抽取一张可发图片 |
| 指定或排除标签 | `/danbooru scenery -snow` | 最多两个不同标签，正向与反向合计。也可只写排除标签 |
| 查找抽图标签 | `/danbooru search 初音` | 返回最多 5 条抽图建议 |
| 搜索作品 | `/danbooru posts scenery -p 2` | 支持站点搜索式，返回带图号的列表 |
| 查看站点计数 | `/danbooru count scenery` | 包含本地过滤掉的作品 |
| 看图、资料、自述 | `/danbooru post 42`、`info 42`、`commentary 42` | 先重新检查该作品是否公开可见且允许展示 |
| 评分榜、浏览榜、热搜 | `/danbooru popular week`、`viewed`、`hot` | 评分榜可选 `day`、`week`、`month`。三种榜单末尾均可加 `YYYY-MM-DD` |
| 查标签与关联标签 | `/danbooru tags sky`、`related sky` | 查询标签资料或相关标签 |
| 查画师 | `/danbooru artists 关键词`、`artist 编号` | 列表、别名和主页 |
| 查图集 | `/danbooru pools 关键词`、`pool 编号` | 按图集顺序展示作品 |
| 查 Wiki | `/danbooru wiki blue sky` | 接受标题或编号 |
| 查看帮助 | `/danbooru help` | 装有 `@koishijs/plugin-help` 时还可用 `/danbooru posts -h` |

表中省略命令头的示例也需加上 `/danbooru`。每页检查 8 条，页码使用 1～1000 的十进制整数，如 `-p 2`，不接受 `02` 或 `1e2`。`-p` 或 `--page` 可写在搜索式前后，每次只传一次。过滤后保留原始序号，不从下一页补齐，当前页为空时仍可能有下一页。

## 配置

控制台按用途分组，`koishi.yml` 沿用扁平字段。以下均为插件默认值。

| 指令与权限 | 默认值 | 说明 |
| --- | --- | --- |
| `aliases` | `['anime']` | 替换默认别名，支持中文和可选的前导 `/`。`[]` 关闭额外别名，保留主命令 |
| `enableBrowse` | `true` | 关闭后只保留抽图、标签建议和基础帮助，服务仍可用 |
| `allowedUsers` | `[]` | 私聊用户 ID 字符串列表。空列表或包含 `'*'` 时不限用户 |
| `groupChat` | `true` | 关闭后只响应私聊命令，日榜由 `dailyPush` 独立控制 |

`allowedUsers` 只匹配私聊 `userId`，同一 ID 在不同平台可能共用授权。按平台、群组或机器人隔离时使用 Koishi 作用域。服务调用方自行检查权限。

| 作品筛选 | 默认值 | 说明 |
| --- | --- | --- |
| `ratings` | `['g', 's', 'q']` | 可选 `g` 一般、`s` 敏感、`q` 存疑、`e` 露骨。`[]` 暂停抽图、作品浏览和日榜 |
| `excludedTags` | `['male_focus', 'yaoi', 'furry', 'monster_girl', 'monster_boy']` | 填写正式标签名，省略减号。自定义列表整体替换默认值，`[]` 清空自定义排除 |

即使清空 `excludedTags`，仍会过滤 AI 生成或辅助标签、缺失或空白的作品标签，以及删除、封禁、待审核或缺少匿名可见文件地址的作品。指定 `rating:` 搜索式也不会放宽本地分级。

| 图片与说明 | 默认值 | 说明 |
| --- | --- | --- |
| `imagePreference` | `'sample'` | 优先预览图。设为 `'original'` 优先原图 |
| `maxImageSize` | `5000000` | 单张上限，1～5,000,000 字节的整数 |
| `showArtist` | `true` | 在发图说明里显示画师 |
| `showSource` | `true` | 显示可识别的 Pixiv 作品编号或 X 帖文编号 |
| `showRating` | `false` | 显示分级 |

三项说明开关同时影响聊天发图与日榜，保留图号，不改动 `info` 和列表。只下载 `cdn.donmai.us` 下符合要求的 JPEG 或 PNG。首选版本缺失、超限、结构损坏或发生可重试的临时错误时，在剩余时间内尝试另一版本。403 或 429 会停止本次下载。

| 请求设置 | 默认值 | 说明 |
| --- | --- | --- |
| `requestTimeout` | `15000` | 单次图库查询总时限，1,000～60,000 毫秒的整数 |
| `maxConcurrency` | `4` | 每个实例同时处理的 API 请求和图片下载总数，1～16 的整数 |

每个实例还可排队 8 个请求，排队最多 3 秒。部分元数据缓存 60 秒，随机抽图、作品列表和按图号获取的详情会重新请求。相同图片的并发下载可合并。重载时取消旧实例的请求，已提交给平台的消息仍可能送达。

## QQ 群日榜

启用前确认 QQ 机器人在线、目标群允许主动发消息，且群组处于插件作用域内。**当天已过计划时间时，启用插件可能立即补发。**

| 日榜设置 | 默认值 | 说明 |
| --- | --- | --- |
| `dailyPush` | `[]` | 每群一行。空列表关闭投放 |
| `dataDir` | `'data/danbooru'` | 投放记录目录，相对 Koishi 的 `baseDir` 解析 |

```yaml
plugins:
  danbooru:
    ratings: ['g']
    dataDir: data/danbooru
    dailyPush:
      - groupId: 'your_group_openid'
        time: '20:00'
        count: 3
```

| 计划字段 | 默认值 | 说明 |
| --- | --- | --- |
| `groupId` | 必填 | QQ 群 openid，即 `channelId`，1～128 位字母、数字、下划线或连字符 |
| `time` | `'20:00'` | 北京时间，24 小时制 `HH:mm` |
| `count` | `3` | 每天最多占用的投放名额，1～10 的整数 |
| `botId` | 省略 | 机器人 `selfId`。作用域内匹配多个 QQ 机器人时必须指定 |

日榜从计划时刻对应的美东最近结束日取评分前十，按原名次筛选。过滤、不可下载或缺少分片上传能力时可能少发。图库或上传临时失败通常在 5 分钟后重试，明确拒绝时逐步延长到最多 2 小时。回执不明时保留名额以免重发。

请为 `dataDir` 使用持久化目录，容器迁移或更换实例时保留旧记录。投放中的记录和旧数字记录如何恢复，见[日榜与重载](docs/architecture.md#日榜与重载)。

## 常见问题

| 现象 | 优先检查 |
| --- | --- |
| 所有图库命令都没有响应 | 检查插件日志、作用域、前缀与权限。主命令或已启用的标准子命令被占用时会跳过整组聊天命令，服务与日榜仍按配置运行 |
| 只有别名不可用 | 别名或它的斜杠形式被占用时会跳过该组别名，改用主命令。使用 @ 唤起时，帮助和后续操作提示会优先使用当前会话可用的前缀 |
| 找到作品却发不出图 | 用 `info` 检查作品可见性。核对文件格式、大小、CDN 连通性及适配器回执 |
| 提示查询过于频繁 | 排队过久、队列已满或上游返回 429 都可能触发。收到 429 后按主机冷却，默认 30 秒，`Retry-After` 限制在 1 秒到 5 分钟 |
| 日榜少发或没有补发 | 检查计划时区、`botId`、分级、上传能力和当日记录。`done` 或未知回执会影响再次投放，请勿手动删除占位文件 |

## 作为 Koishi 服务复用

在注入 `danbooru` 的作用域中调用。下面的函数返回保留原始名次的列表，便于 Bridge 或菜单插件自行展示。

```ts
import type { Context } from 'koishi'
import type {} from 'koishi-plugin-danbooru'

export async function listScenery(ctx: Context) {
  return ctx.danbooru.posts.search({ tags: ['scenery'], page: 2, limit: 8 })
}
```

给用户展示榜单优先使用 `rankings.popular()`，按图号发图使用 `media.get(id)`。**旧 `popular()` 返回未过滤的原始榜单副本。** 所有服务调用都由调用方鉴权，输出上游文本时需按目标平台转义。

[完整 API 和错误码](docs/api.md) · [扩展与离线验证](docs/extending.md) · [仓库维护指南](https://github.com/Mlnikko/Koishi-Danbooru/blob/main/AGENTS.md)
