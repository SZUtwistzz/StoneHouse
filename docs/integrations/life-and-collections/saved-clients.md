# 私有工作台的官方收藏来源配置

11 月 24 日新加坡私有连接入口已发布。YouTube 客户端已在 Mac 检查，所有者已确认 X 的应用配置和知乎的密钥、公开收藏夹及额度。本轮发布核对三家真实账号绑定数均为 0。新加坡尚未导入这三家的应用配置。本人授权和首轮同步待验。[正式发布回执](../../ops/production-status.md)

11 月 25 日，所有者补充确认：11 月 24 日已在 Codex 协助下完成 X、YouTube 和知乎各自的 API 控制台配置，手中仍保存着部分密钥和令牌。后续接入从核对现有配置与各平台所需字段开始，仅补缺项，再经私有入口办理生产接入。

在目标环境导入专用应用配置，重启该工作台后，到私有连接管理页办理授权或启用同步。未导入的来源默认关闭。YouTube 与 X 各自办理用户授权。知乎个人模式使用密钥所属账号，启用前需确认该账号的 API 计费与额度。

| 来源 | 官方控制台配置 | 通过标准输入导入的 JSON |
| --- | --- | --- |
| YouTube | 为收藏同步单独创建 Google Web 应用客户端，启用 YouTube Data API v3，申请 `youtube.readonly` | Google 下载的 Web 客户端 JSON，或含 `clientId` 和 `clientSecret` 的对象。[Google Web 应用授权](https://developers.google.com/identity/protocols/oauth2/web-server) |
| X | 在应用中配置 OAuth 2.0 Authorization Code + PKCE，用户授权 `bookmark.read`、`tweet.read`、`users.read`、`offline.access` | 含 `clientId` 的对象。机密客户端另填 `clientSecret`。[X OAuth 2.0](https://docs.x.com/fundamentals/authentication/oauth-2-0/authorization-code) |
| 知乎 | 在知乎数据开放平台个人中心创建 Access Secret，使用本人的公开收藏夹 | 仅含 `accessSecret` 的对象，个人模式免注册回调地址。[知乎开放平台](https://developer.zhihu.com/) |

### 登记回调

**YouTube 和 Gmail 必须分别使用两个 Google Cloud 项目，各自创建 Web 客户端。** Google 撤销授权会使同一用户在该项目所有客户端已获准的访问和刷新令牌失效。请在 Google Cloud 控制台核对两个项目的项目 ID 或编号。同项目换一个客户端仍有影响。工作台在导入时比对已有客户端 ID、可识别的项目编号和已保存的项目 ID，启动时再次核对。早期 Gmail 配置可能只保存了客户端 ID。[Google 对项目级撤权的说明](https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke)

| 环境 | YouTube | X |
| --- | --- | --- |
| Mac 私有工作台 | `http://127.0.0.1:5174/v1/collections/saved-accounts/youtube/callback` | `http://127.0.0.1:5174/v1/collections/saved-accounts/x/callback` |
| 新加坡私有工作台（Mac SSH 隧道） | `http://localhost:5175/v1/collections/saved-accounts/youtube/callback` | `http://127.0.0.1:5175/v1/collections/saved-accounts/x/callback` |

若统一 JSON 另填 `redirectUri`，其值须与表中该来源、该环境的地址完全相同。

### 一次性导入

先将配置放在仓库外仅本人可读的位置。下列示例以 YouTube 为例，X 和知乎分别将 `youtube` 改为 `x` 和 `zhihu`，并选择对应的输入文件。

Mac 在项目的 `backend/` 目录执行。

```sh
node --import tsx scripts/personal-mail.ts saved-client youtube < "$PRIVATE_CLIENT_FILE"
```

已批准启用的云端版本可从 Mac 通过运维手册中的新加坡连接传入标准输入。

```sh
ssh -T -i "$HOME/.ssh/stone-house-sg" -o BatchMode=yes -o StrictHostKeyChecking=yes ubuntu@43.156.91.27 \
  'cd ~/stone-house/deploy && sudo docker compose exec -T workbench node dist/cli/cloud-mail.js saved-client youtube' < "$PRIVATE_CLIENT_FILE"
```

每个来源的 `saved-<来源>-client.enc` 独立加密保存，权限为 `0600`。Mac 使用登录钥匙串中的工作台主密钥，文件位于 `~/Library/Application Support/Stone House/Mail/`。新加坡使用工作台主加密卷，容器内路径为 `/data/`。同来源重新导入会原子替换原配置。损坏或文件权限异常时，仅关闭该来源。
