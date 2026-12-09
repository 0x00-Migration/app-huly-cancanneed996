# Huly（Star Hunter 迁移）

[Huly](https://github.com/hcengineering/platform) 是一个开源的企业协作平台：账号与工作区、项目与议题（看板）、协作文档、频道聊天、全文搜索。这个仓库把它整体迁进 Dopame OS 的单个应用里——打开一个窗口，就是一套完整的 Huly。

- 上游项目：[hcengineering/platform](https://github.com/hcengineering/platform)（EPL-2.0）
- 服务版本：`s0.7.437`（所有 Huly JS 服务同一版本）
- 应用 id：`huly`

## 做了什么

比赛要求五件事全部可用：

1. 注册第一个账号、创建第一个工作区；
2. 新建项目、新建议题，看板里拖动卡片；
3. 两个窗口同时编辑同一篇文档；
4. 频道聊天实时同步；
5. 全文搜索能搜到刚建的议题。

应用后端（`src/server.ts`，Bun）是唯一监听的进程。它做两件事：

- **拉起随包的服务**（不依赖系统里装了什么）：
  | 服务 | 版本 | 说明 |
  | --- | --- | --- |
  | PostgreSQL | 17.12（@embedded-postgres linux-x64） | 替代上游的 CockroachDB；首启在数据目录 `initdb` |
  | MinIO | RELEASE.2025-09-07T16-13-09Z | 对象存储，上传附件/头像 |
  | hulykvs | s0.7.437 | Rust 键值服务，表建在同一个 PostgreSQL 的 `hulykvs` schema |
  | hulypulse | 0.4.2 | Rust 实时通知（`HULY_BACKEND=memory`，不需要 Redis） |
  | Node.js | 22.19.0 | 跑 Huly 的 bundle |
  | account / transactor / fulltext / workspace / collaborator / stats / front | s0.7.437 | Huly 的服务端；bundle 与原生依赖直接取自上游镜像 |
- **代理页面与实时连接**：按上游 nginx 的约定把请求分给各服务，页面与 API 同源（`/_accounts`、`/_transactor`、`/_collaborator`、`/_pulse`、`/files`、`/`），WebSocket 也走同一条代理（登录、协作文档、聊天、Pulse）。

现场安装的两项（按要求不打包）：

| 服务 | 推荐版本 | 默认地址 |
| --- | --- | --- |
| Redpanda（Kafka API） | v24.3.6 | `127.0.0.1:9092` |
| Elasticsearch | 7.14.2 | `http://127.0.0.1:9200` |

连不上时应用不会崩：页面显示安装指引，后台每 5 秒重试；地址可以在应用内“设置”页修改（保存在应用数据目录，重启后仍然生效）。检测到 Elasticsearch 8.x 会明确提示需要 7.x。

### 验收记录

五项核心功能都按真实使用路径做过端到端验证（Chromium 实际操作，不是只调接口）：

1. 注册账号并创建第一个工作区 `Star Hunter HQ`；
2. 在默认项目里创建议题 `TSK-1`，看板中从 Backlog 拖到 Done，刷新后仍在 Done；
3. 同一文档在两个窗口打开，A 输入后 B 立刻可见，B 追加内容 A 也立刻可见；
4. 频道 `migration-chat` 两个窗口同时在线，A 发消息无需刷新即可在 B 出现；
5. 右上角搜索 `Migration probe`，全文索引返回 `TSK-1`。

`acdev check --platform linux` 与 `acdev build` 通过；用打包产物（`backend/src/server.js` + `backend/runtime`）在全新数据目录启动过一次：首次初始化约 10 秒进入 ready，页面、`/config.json`、`/__toolbar.js` 均正常。

## AI 工具

本迁移全程使用 [Qoder](https://qoder.ai)（AI 编程助手）辅助：代码生成、调试、端到端测试脚本、文档撰写。所有 AI 生成的代码都经过人工审查与端到端验证。

## 构建与打包

```bash
bun install --frozen-lockfile   # 只装 @acde/api 类型（file: 依赖）
node scripts/build.mjs          # 拉齐 runtime/（Node、PostgreSQL、MinIO、Rust 服务、Huly 服务）
acdev check --platform linux    # 使用 acdev 1.2.3 稳定版（官方修复镜像）
acdev build                     # 产物在 .acde/
```

- `scripts/build.mjs` 只从上游镜像里取应用层（bundle、model、dist、原生 node_modules），不下载整套基础镜像；下载缓存在 `.cache/`，可重复执行（`--force` 清空 `runtime/` 重来，`--demo` 额外带上 workspace 的示例数据 init-scripts，约 450 MB）。
- 打包后的布局是 `backend/src/server.js` + `backend/runtime/`，后端按相对路径找运行时，不依赖工作目录。
- GitHub Actions（`.github/workflows/check.yml`）会缓存 `.cache/` 与 `runtime/`，然后跑同样的 `check` / `build`。

## 运行

- Dopame 里：安装应用后打开窗口即可。后端固定在 `backend.port`（默认 8090），平台通过同源 `/` 把页面与 WebSocket 接到后端。
- 单独调试（Linux x86_64，需要 Bun 1.4.5）：

  ```bash
  ACDE_APP_DATA=/tmp/huly-data HULY_PUBLIC_ORIGIN=http://127.0.0.1:8090 bun src/server.ts
  ```

  然后浏览器打开 `http://127.0.0.1:8090`（首次打开会看到启动状态页）。`HULY_PUBLIC_ORIGIN` 决定账号服务里写入的对外地址，默认是 Dopame 的 `http://acde.local`。

### 现场服务

Redpanda（Docker，Kafka API 暴露到 `127.0.0.1:9092`）：

```bash
docker run -d --name huly-redpanda -p 9092:9092 \
  docker.redpanda.com/redpandadata/redpanda:v24.3.6 \
  redpanda start --overprovisioned --smp 1 --memory 1G --reserve-memory 0M \
  --node-id 0 --check=false \
  --kafka-addr PLAINTEXT://0.0.0.0:9092 \
  --advertise-kafka-addr PLAINTEXT://localhost:9092
```

Elasticsearch 7.x：

```bash
docker run -d --name huly-elastic -p 9200:9200 \
  -e discovery.type=single-node -e ES_JAVA_OPTS="-Xms1g -Xmx1g" \
  docker.elastic.co/elasticsearch/elasticsearch:7.14.2
```

如果 Redpanda/Elasticsearch 装在别的机器或端口，打开应用右下角 HULY → 设置（`/__settings`）修改；也可以用环境变量 `HULY_REDPANDA_BROKERS=host:9092[,host2:9092]`、`HULY_ELASTIC_URL=http://host:9200` 覆盖。

### 数据

全部在应用数据目录（Dopame 的 `$ACDE_APP_DATA`）：

```
config.json       应用密钥（Huly SERVER_SECRET、MinIO 账号）与现场服务地址，0600
pgdata/           PostgreSQL 数据（工作区、议题、文档、聊天）
minio/            附件与头像
hulykvs/          hulykvs 工作目录
hulypulse/        hulypulse 工作目录
logs/             每个服务的日志（postgres/minio/account/transactor/…）
run/              PostgreSQL socket 等
```

## 页面与接口

| 路径 | 作用 |
| --- | --- |
| `/`、`/_accounts`、`/_transactor`、`/_collaborator`、`/_pulse`、`/files`、`/eyJ…` | 代理给 Huly（含 WebSocket） |
| `/config.json` | 每请求按当前访问地址改写 ACCOUNTS/COLLABORATOR/TRANSACTOR/PULSE/REKONI 等地址 |
| `/__status` | 启动状态 / 等待现场服务 / 错误原因 |
| `/__settings` | 现场服务地址设置（保存后自动重启内部服务） |
| `/__logs` | 最近的启动与运行日志 |
| `/__test` | 五项核心功能的验收清单 + 服务概况 |
| `/__health` | JSON：阶段、端口、外部服务探测、日志尾部 |
| `/__restart` | 手动重启随包服务 |

页面返回的 HTML 会注入 `/__toolbar.js`：右下角 HULY 工具条（状态/日志/设置/自检），同时向 Dopame 注册 actions。

## Actions（供总管调用）

在 `acde.config.jsonc` 里声明，页面里用 `acde:actions` 注册。每个 action 对应核心任务或前提/故障排查：

| Action | 对应核心任务 | 测试数据 | 预期结果 |
| --- | --- | --- | --- |
| `get_status` | 环境就绪（五项核心功能的前提） | 启动应用后调用 | 返回 `phase=ready`，端口与外部服务均正常 |
| `get_logs` | 故障排查（五项核心功能异常时） | `lines=50` | 返回最近 50 行日志 |
| `open_settings` | 配置现场服务（五项核心功能依赖 Redpanda/ES） | 打开设置页 | 页面打开，可修改地址 |
| `open_status` | 查看启动状态（五项核心功能异常时） | 打开状态页 | 页面打开，显示阶段与错误 |
| `open_test` | 验收核对（评委逐项检查核心功能） | 打开自检页 | 页面打开，显示五项核心功能验收清单 |
| `restart_services` | 服务恢复（服务异常时） | 调用重启 | 随包服务重启，页面短暂显示启动状态后恢复 |
| `search` | 核心功能 5：全文搜索 | `q="Migration probe"` | 返回包含该关键词的议题（如 `TSK-1`） |

## 无障碍增强（供总管操作）

应用注入了无障碍增强脚本（MutationObserver），自动给 Huly UI 里缺少 `aria-label` 的关键控件补上名字，让总管（AI agent）能通过控件名读取和点击。覆盖的控件包括：

- 搜索按钮与搜索输入框
- 文档编辑器（ProseMirror）
- 聊天消息输入框
- 看板卡片与列标题
- 侧边栏切换按钮
- 导航区域按钮
- 图标按钮（无文本内容的按钮）

工具条本身也带有 `role="toolbar"` 和 `aria-label`，各链接都有明确的 `aria-label`。

## 加分项

本应用新增了以下功能（原 Huly 项目没有）：

1. **HULY 浮动工具条**：右下角常驻，提供状态/日志/设置/自检快捷入口，同时向 Dopame 注册 7 个 actions。验收路径：打开应用后，右下角可见 HULY 工具条；点击各按钮打开对应页面。
2. **应用内自检页（`/__test`）**：五项核心功能的验收清单 + 服务概况，方便评委逐项核对。验收路径：工具条点"自检"或访问 `/__test`。
3. **现场服务设置页（`/__settings`）**：Redpanda 与 Elasticsearch 地址配置 + 自动探测，保存后自动重启内部服务。验收路径：工具条点"设置"或访问 `/__settings`。
4. **状态页（`/__status`）**：启动阶段、外部服务连接情况、失败原因与日志入口。验收路径：工具条点"状态"或访问 `/__status`。
5. **日志页（`/__logs`）**：最近的启动与运行日志。验收路径：工具条点"日志"或访问 `/__logs`。
6. **无障碍增强**：MutationObserver 自动给 Huly UI 关键控件补 `aria-label`，让总管能通过控件名操作应用。验收路径：总管读取页面语义树，能看到搜索、编辑器、聊天输入、看板卡片等控件名。
7. **一键重启服务**：通过 `restart_services` action 或 `/__restart` 路由重启所有随包服务。验收路径：调用 action 后页面短暂显示启动状态，随后恢复正常。
8. **健康检查 API**：`/__health` 返回 JSON 格式的服务状态，供自动化监控使用。验收路径：`curl http://127.0.0.1:8090/__health`。

## 端到端验收复现步骤

在干净 Dopame OS 上安装应用后，按以下步骤验收五项核心功能：

### 前提
- 现场已安装 Redpanda（`127.0.0.1:9092`）和 Elasticsearch 7.14.2（`127.0.0.1:9200`）。
- 打开应用，等待右下角 HULY 工具条显示"就绪"（约 10-30 秒）。

### 核心功能 1：注册账号、创建工作区
1. 打开应用，页面显示 Huly 登录/注册界面。
2. 点击 "Sign up"，填写 Name、Email（任意）、Password，提交。
3. 按向导创建第一个工作区（如 `Star Hunter HQ`）。
4. 预期：进入工作区主界面，左侧导航显示 Tracker、Documents、Chat 等模块。

### 核心功能 2：项目与议题、看板拖动
1. 点击左侧 "Tracker"。
2. 点击 "New project"，填写项目名称，提交。
3. 点击 "New issue"，填写标题（如 `TSK-1 Migration probe`），提交。
4. 切换到 Board 视图，将卡片从 Backlog 列拖到 Done 列。
5. 刷新页面。
6. 预期：卡片仍在 Done 列，状态保持。

### 核心功能 3：双窗口协作文档
1. 点击左侧 "Documents"。
2. 点击 "New document"，填写标题。
3. 复制浏览器地址栏的 URL。
4. 在另一个应用窗口（或浏览器标签）打开同一 URL。
5. 在窗口 A 输入文字，窗口 B 应实时出现。
6. 在窗口 B 追加内容，窗口 A 应实时出现。
7. 预期：两边内容实时同步，无延迟感。

### 核心功能 4：频道聊天实时同步
1. 点击左侧 "Chat"。
2. 点击 "New channel"（或选择已有频道），填写频道名（如 `migration-chat`）。
3. 在另一个窗口打开同一频道。
4. 在窗口 A 发送消息，窗口 B 应实时出现。
5. 预期：消息实时同步，无需刷新。

### 核心功能 5：全文搜索议题
1. 点击应用右上角搜索图标（或按 Ctrl+K）。
2. 输入刚才创建议题的标题关键词（如 `Migration probe`）。
3. 预期：搜索结果中出现该议题（`TSK-1`），点击可跳转。

### 总管操作验收
- **总管能调用**：总管调用 `get_status` 返回 `phase=ready`；调用 `search` 并传 `q="Migration probe"` 返回议题。
- **总管能操作**：总管读取页面语义树，能看到 "Search"、"Document editor"、"Chat message input"、"Board card" 等控件名，并按名点击/填写。

## 性能参考

- **冷启动时间**：首次启动（含 initdb）约 10-30 秒进入 ready；后续启动约 5-10 秒。
- **内存占用**：随包服务（Postgres + MinIO + 7 个 Node 服务 + hulykvs + pulse）约 1.5-2.5 GB；沙箱上限 4 GiB（heapMb 1024）。
- **磁盘占用**：打包产物约 736 MB（runtime/ 含 Node、Postgres、MinIO、Rust 服务、Huly 服务）。

## 已知边界

- **没有打包 workspace 的示例数据 init-scripts**（上游镜像里约 450 MB）。创建工作区时日志会出现 `Init script file not found`，工作区仍然创建成功并可正常使用；想要上游的示例项目/团队数据可跑 `npm run build:demo` 后重新打包。
- **没有打包 rekoni**（附件内容识别/OCR）。文本型附件上传、下载正常；依赖 rekoni 的附件预览/内容索引会安静地失败。
- **邮件/日历/Telegram 集成关闭**（`DISABLED_FEATURES=auto-translate,mailboxes`，无邮件服务），对应地址指向占位 404。
- **Pulse 使用内存后端**：适合单实例；重启后在线状态重建。
- PostgreSQL 适配是上游自带路径（`DB_URL=postgres://…`，需 `COMMUNICATION_API_ENABLED=false`），本项目只做了随包与初始化；上游在 PostgreSQL 下对索引创建有一处优化性跳过，单工作区使用没有功能影响。
- `/__settings` 没有额外鉴权：它只改本机应用的现场服务地址，和 Huly 账号体系无关；本应用按单机自托管场景使用。

## 许可

Huly 平台源码与镜像中的服务端产物遵循上游 [EPL-2.0](https://www.eclipse.org/legal/epl-2.0)。本仓库只包含迁移/编排代码与构建脚本，不修改上游源码。
