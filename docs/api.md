# 在 Koishi 中使用图库服务

服务名为 `danbooru`。使用 `ctx.inject(['danbooru'], …)` 或声明服务依赖，在注入作用域内注册自己的功能。插件卸载时 Koishi 会撤销该作用域。请勿把旧服务保存到全局变量。完整声明见 [index.d.ts](../index.d.ts)。

调用方负责鉴权，包括私聊、群聊和平台范围。`allowedUsers`、`groupChat`、`enableBrowse` 仅作用于本插件的聊天命令。服务会执行作品分级、强制 AI 排除和标签过滤。`popular()` 是保留的原始榜单接口，详见下文。标签、画师、Wiki、热搜和站点计数独立于作品分级。

## 接入方式

下表帮助现有调用方选择接口。分组 API 与 `DanbooruError` 从 `0.1.4` 起提供。`0.1.3` 仅提供旧方法。需要兼容该版本时，先检查 `danbooru.posts?.search` 是否可用，避免直接在旧包上导入或判断 `DanbooruError`。

| 目的 | 分组方法 | 旧接口的区别 |
| --- | --- | --- |
| 自行排版搜索结果 | `posts.search({ tags, page })` | `browse()` 已生成回复文本或媒体 |
| 从图号直接发图 | `media.get(id)` | `getPost(id)` 再 `readArtwork(post)` 需分别处理 `undefined` |
| 抽取作品资料 | `posts.random({ tags })` | `random(tags)` 会下载图片，可能返回提示文本 |
| 展示评分榜 | `rankings.popular({ date, scale })` | `popular()` 返回未过滤的原始作品 |

## 示例

下面的调用方处理空页、筛选后的排名和限流。向聊天发送上游文字时应用 Koishi 转义。

```ts
import { h, type Context } from 'koishi'
import { DanbooruError } from 'koishi-plugin-danbooru'

export function apply(ctx: Context) {
  ctx.inject(['danbooru'], scope => {
    const { danbooru } = scope
    // 对接自己的命令时，请按所需范围设置访问权限。
    scope.command('landscape', '查看风景图号', { authority: 2 }).action(async () => {
      try {
        const page = await danbooru.posts.search({ tags: ['scenery'], page: 2, limit: 8 })
        if (!page.items.length) return page.hasNext ? '本页没有可展示的作品，可以继续翻页。' : '没有匹配的作品。'
        return h.escape(page.items.map(p => p.rank + '. #' + p.id + ' ' + p.artist).join('\n'))
      } catch (error) {
        if (error instanceof DanbooruError && error.code === 'RATE_LIMITED') return '请求过多，稍后再查。'
        return danbooru.formatError(error, true)
      }
    })
  })
}
```

## 结构化方法

下表省略 `ctx.danbooru.` 前缀。方法均返回 Promise。所有 ID 都是正安全整数。搜索式最长 500 字符，标签数组按空格拼接。目录搜索接受 `{ keyword?, page?, limit? }`，榜单接受 `{ date?, page?, limit? }`。日期为 `YYYY-MM-DD`，默认取美东最近结束的榜单日。

| 方法 | 返回值与约定 |
| --- | --- |
| `posts.search({ tags, page, limit })` | `Page<PostItem>`，所有参数可省略。`tags` 接受字符串或字符串数组 |
| `posts.get(id)` | 重新获取匿名可见的作品资料并核对过滤条件 |
| `posts.random({ tags })` | 随机作品资料，省略参数即无指定标签。数组中最多两个不同标签，支持 `-snow`，最多检查三个候选，不下载图片 |
| `posts.count(tags?)` | 站点计数，含本地筛掉的作品 |
| `posts.commentary(id)` | 先重新核对作品，随后返回画师自述。可展示的作品缺少自述时返回 `undefined`。响应中如有 `post_id`，必须与请求图号一致，否则抛出 `INVALID_RESPONSE` |
| `tags.search(options?)` | `Page<DanbooruTag>` |
| `tags.suggest(keyword)` | 最多五个可用于抽图的标签，关键词最长 170 字符 |
| `tags.related(tag)` | 去掉首尾空白后查询，返回的关联标签数组会忽略大小写排除原标签 |
| `artists.search(options?)` · `artists.get(id, options?)` | 画师分页，或带 `urls: Page<string>` 的画师详情 |
| `pools.search(options?)` · `pools.get(id, options?)` | 图集分页，或带 `posts: Page<PostItem>` 的图集详情。保留图集顺序 |
| `rankings.popular(options?)` | 过滤后的评分榜，附 `date` 和 `scale`。支持 `day`、`week`、`month`，默认 `day` |
| `rankings.viewed(options?)` · `rankings.hot(options?)` | 浏览榜作品，或热搜 `{ term, count, rank }`。两者都带 `date` |
| `wiki.get(titleOrId)` | 标题字符串或数字编号对应的 Wiki 记录，保留正文换行 |
| `media.get(id)` | 重新核对当前作品资料后下载，返回 `{ bytes, mime, id, caption }` |
| `media.read(post)` | 直接检查已有作品对象并下载。仅传入可信的近期图库响应，来自用户的图号使用 `media.get(id)` |

`Page<T>` 包含 `items`、`page`、`limit`、`hasNext`。页码从 1 开始，最大 1000。每页默认 8 条，可设 1～100。作品列表条目保留该接口选取的上游字段，增加原始序号 `rank` 和画师标签 `artist`，画师未知时为空字符串。过滤后不跨页补齐。例如每页 8 条，第 2 页仅最后一条合规时，唯一结果的 `rank` 为 16。

上游仅返回当前页时，`hasNext` 依据原始页是否已满判断，不能保证下一页存在合规结果。浏览榜与热搜返回整榜，按实际长度判断。不要通过 `items.length` 推断总量。结果和媒体字节由调用者独立持有，改动不会写回缓存。

## 作品字段与下载

- `tag_string_artist` 是站点画师标签。列表中的 `artist` 取自该字段，不做昵称解析。需要完整资料时调用 `posts.get(id)`。
- 作品列表保留上游提供的 `pixiv_id` 和 `source`。`media.read(item)` 可直接生成来源说明，无需另外请求详情。
- 两个文件地址可能仅有一个可用。处理 `file_url` 和 `large_file_url` 时兼容缺失和 `null`，例如 `post.large_file_url ?? post.file_url`。旧 `popular()` 还可能包含缺少 `tag_string` 或其值为 `null` 的记录。
- `media.get(id)` 重新核对资料。`media.read(post)` 和旧 `readArtwork(post)` 在下载前按传入的作品资料固定图号、候选地址与说明，后续修改传入对象不会改变返回结果。`bytes` 为 Node.js `Buffer`，`mime` 为 `image/jpeg` 或 `image/png`。

## 失败处理

结构化调用失败会抛出导出的 `DanbooruError`。用 `code` 区分结果，`status` 和 `cause` 在可用时提供诊断信息。实例停用引发的取消可能是原生 `AbortError`。不要把底层异常或请求地址直接发到群里。

| `code` | 含义 |
| --- | --- |
| `INVALID_QUERY` | 参数无效，或图库拒绝查询语法 |
| `NOT_FOUND` | 请求的资源缺失，或随机查询未找到作品 |
| `FILTERED` | 作品或详情被过滤，缺少展示所需的资料，或暂停展示作品 |
| `RATE_LIMITED` | 图库限流、请求排队已满或等待过久 |
| `TIMEOUT` | 请求超出时限 |
| `FORBIDDEN` | 站点拒绝访问 |
| `INVALID_RESPONSE` | JSON 无法解析或响应字段不符合接口约定 |
| `MEDIA_UNAVAILABLE` | 没有可发送的 JPEG 或 PNG，包括文件超限或结构损坏 |
| `NETWORK_ERROR` | 其他上游或网络错误 |

## 旧接口

- `config` 保持只读快照，包含 `ratings`、`excludedTags`、`enableBrowse`。`tagNamePattern` 用于检查单个标签，`isAllowed(post)` 只判断内容策略，不保证文件可下载。
- `searchTags(keyword)` 返回带 `/danbooru` 示例的纯文本。`random(tags?)` 与 `browse(input)` 返回图片对象或纯文本。`browse('posts sky -p 2')` 与聊天命令共用页码规则，只接受 1～1000 的十进制整数，不带前导零。
- `getPost(id)` 在作品不存在、不可见或被过滤时返回 `undefined`。`readArtwork(post, deadline?)` 在作品被过滤或没有可用图片时返回 `undefined`，网络故障等错误仍可能抛出。可选截止时间是以毫秒计的绝对 `performance.now()` 时间戳。
- `popular(date?, scale?, limit?, page?)` 返回原始榜单副本，默认 10 条，**可能包含未通过筛选的作品**。面向用户展示时优先用 `rankings.popular()`。
- `lastClosedChart(timestamp)` 接收 Unix 毫秒时间戳。`formatError(error, allowSyntax?)` 生成可读提示，第二个参数允许显示查询语法提示。
