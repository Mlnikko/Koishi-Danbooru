# 更新记录

本页记录影响安装、配置、插件联动和日榜数据的变化。版本以安装包 `package.json` 和对应 Git 标签为准。

## 未发布

### 从 0.1.3 升级

已有配置继续使用扁平字段，不需要重写 `koishi.yml`。默认别名仍为 `anime`，默认允许 G、S、Q 分级。请在更新前检查以下差异。

| 场景 | 变化与操作 |
| --- | --- |
| 自定义命令和权限 | 空格与点号写法都经过 Koishi 子命令和分页选项的权限检查。原来只配置主命令权限的实例应复查子命令及 `page` 权限 |
| 与其他插件共存 | 标准命令名冲突时会跳过整组聊天命令，服务和日榜保留。额外别名冲突仅跳过相应别名组 |
| 标签或图片不完整 | 即使 `excludedTags: []`，也会过滤标签列表缺失的作品。图片增加结构与尺寸检查，部分曾可发送的文件会被跳过 |
| 代理与限流 | 提供 `ctx.http` 时使用宿主 HTTP 配置。升级后若无法查询或发图，分别检查站点和 CDN 的代理与访问规则 |
| Bridge 或菜单插件 | 旧方法继续保留。`getPost(id)` 现在也要求匿名可见的文件地址。展示榜单时从原始 `popular()` 切换到过滤后的 `rankings.popular()` |
| QQ 日榜 | 保留 `dataDir` 和原有群目录，继续识别数字图号及 `done`。更换实例前停用旧计划，避免两个进程同时投递 |

**日榜迁移与回退**　升级前保存配置和投放记录，切换期间可设 `dailyPush: []`。新版本在等待回执时会写入带 `id` 和 `pendingUntil` 的对象。旧版按数字图号处理记录，不能正确识别这种在途状态。如需回退，先暂停投放并核对当天的待确认记录。不要通过清空目录或恢复较早的快照来重试，已送达的图片可能再次发送。

### 新增能力

- `ctx.danbooru` 增加 `posts`、`tags`、`artists`、`pools`、`rankings`、`wiki`、`media` 分组。列表返回分页数据，作品条目保留原始名次。结构化调用可按 `DanbooruError.code` 处理失败，见[服务 API](api.md)。
- 控制台按用途分组，新增 `aliases`、`imagePreference`、`maxImageSize`、`showArtist`、`showSource`、`showRating`、`requestTimeout`、`maxConcurrency`。见 [README 配置表](../README.md#配置)。
- 图库客户端按实例限制并发，按主机处理 429，合并在途图片下载。写入缓存前校验上游响应，卸载时取消旧实例请求。
- QQ 日榜区分明确拒绝、送达确认和未知回执。缺少分片上传能力时跳过超出适配器阈值的图片，继续检查后续候选。
- 插件内部按配置、命令、查询、媒体、调度和投递分层。源码仓库提供 `npm run check` 和 `npm run check:package`，见[扩展与验证指南](extending.md)。

## 0.1.3

[对应源码](https://github.com/Mlnikko/Koishi-Danbooru/tree/v0.1.3) 提供随机抽图、标签搜索、图库浏览、QQ 群日榜和带类型声明的旧版服务。该版本改进负标签解析并复用部分并发查询。与该版本联动时使用 `browse()`、`getPost()`、`readArtwork()` 等[旧接口](api.md#旧接口)。
