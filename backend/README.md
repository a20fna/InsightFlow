# InsightFlow 后端

## 启动

```bash
python -m venv backend/.venv
.\backend\.venv\Scripts\python.exe -m pip install -r backend/requirements.txt
.\backend\.venv\Scripts\python.exe -m uvicorn backend.app.main:app --reload --host 127.0.0.1 --port 8020
```

在项目根目录执行启动命令。先运行 `docker compose up -d --wait postgres`。项目已配置 PyCharm FastAPI 运行项 `InsightFlow`，解释器指向 `backend/.venv`，入口为 `backend/app/main.py`，工作目录为项目根目录，监听 `127.0.0.1:8020`。在 PyCharm 顶部运行配置中选择 `InsightFlow` 并启动 API。

启动前端工作台时，另开终端运行：

```bash
cd frontend
npm run dev
```

API 文档地址为 `http://127.0.0.1:8020/docs`。

定时计划会保存最近 10 次运行记录，可从控制台打开仍保留的分析结果或查看失败原因。告警中心的已读状态按账号保存在 PostgreSQL，并在控制台可见时每 30 秒同步未读数量。启动时会创建 `scheduled_analysis_runs` 与 `alert_trigger_reads` 两张记录表。

## 后端目录

- `backend/app/main.py` 负责创建 FastAPI 应用、挂载路由和初始化演示数据。
- `backend/app/api/` 按健康检查、数据集和分析历史划分 HTTP 路由。
- `backend/app/services/datasets.py` 负责 CSV、Excel、SQLite 文件读取及数据集访问控制。
- `backend/app/schemas.py` 保存请求与响应的数据模型。
- `backend/app/analysis.py` 实现自然语言解析及 Pandas 分析逻辑。
- `backend/app/auth.py` 负责账号、会话和认证依赖。
- `backend/app/database.py` 定义 SQLAlchemy 模型、连接和数据库会话。

## 自然语言模型兜底

默认使用 GPTComing 提供的 OpenAI 兼容 API 地址 `https://api.gptcoming.cn/v1` 和模型 `gpt-6.2-sol`。配置 `OPENAI_API_KEY` 后即可启用，也可用 `OPENAI_BASE_URL` 和 `OPENAI_MODEL` 覆盖默认地址与模型。密钥未配置时，控制台只提供本地规则分析且不发送外部请求。模型只在本地规则无法解析、控制台说明潜在费用且用户点击确认后才会请求 `{OPENAI_BASE_URL}/chat/completions`。

用户确认后，模型请求包含原问题、字段名称/类型及最多约 25,000 字符的数据行。小数据集会发送完整内容，超出上限时按原顺序发送可容纳的前段记录，回答会注明记录范围和可能影响。敏感数据应先移除或避免调用。模型可以返回本地分析表达式并由本地分析器验证，也可以返回自然语言回答。两种结果都保存在现有分析历史记录中，HTML/PDF 报告保留回答。将密钥设置在 PyCharm 运行配置或服务进程环境中，不要写入项目文件或提交到仓库。实际费用以 GPTComing 账户和服务价格为准。

## 指标告警

已启用的规则会在每次新分析保存时，按图表指标名称自动检查。符合阈值的分组写入该账号的告警触发记录，并显示在控制台“最近自动触发”列表。规则可暂停或重新启用。此版本提供站内记录，不会发送邮件、短信或外部 webhook。

告警已读状态保存在服务端，可在同一账号的不同设备同步。最近触发列表支持单条删除，删除时会同步清理对应的已读标记。

## 分析仪表盘

在控制台可将已保存的分析记录加入仪表盘。仪表盘只保存分析记录引用，不复制数据集内容；每个账号只能读取和管理自己的仪表盘。删除分析记忆时会同步解除其仪表盘关联，删除仪表盘不会删除分析历史。

## 定时分析

可将当前自然语言问题按 1 至 365 天的周期执行，并指定精确到分钟的北京时间。创建时会先验证问题能由本地分析规则执行，定时任务不会调用 AI 服务。后台每 30 秒检查到期计划，生成新的账号分析记忆并触发已启用的阈值告警。计划只在 API 进程运行期间执行，执行失败会保留错误信息并按下个周期重试，后续运行保持设定的钟点。

## PostgreSQL 业务数据导入

控制台支持临时填写 PostgreSQL 连接参数、读取可见表清单，并将所选表只读导入为当前账号的 CSV 数据集快照。连接密码不持久化；源连接设置只读事务、5 秒连接超时和 15 秒语句超时。单次快照限制为 50,000 行、25 MB。后续分析和定时任务使用本地快照，源表变化后需重新导入。

## 关联数据集

在控制台的数据空间选择两个已导入的数据集和两侧的关联字段。可保留主表全部行或仅保留匹配行。关联表的非空键值必须唯一，空键不参与匹配。同名补充字段会加上「关联_」前缀，预览会显示匹配行数和结果前 5 行。

保存后，结果作为当前账号的独立数据集参与分析，可继续用作其他关联的输入。每个输入数据集最多 50,000 行，保存结果上限为 25 MB。

被当前账号定时计划引用的数据集不能删除。先删除计划，或将计划改为使用其他数据集，再删除原数据集。

上传多工作表 Excel 或多数据表 SQLite 文件时，InsightFlow 会先列出表名并弹出选择窗。每次导入一个工作表或数据表，其他表可通过再次选择同一文件导入。单表文件会直接导入。

启动时出现 `WinError 10013`，先在 `http://127.0.0.1:8020/docs` 确认监听端口的是 InsightFlow，并检查 API 版本。当前前端通过 Vite 代理连接 `8020`。

1. 在原 PyCharm 运行窗口按停止，或在原终端按 `Ctrl+C`。如果找不到原窗口，在 PowerShell 运行 `netstat -ano -p TCP | Select-String ':8020\s+\S+\s+LISTENING'`，用任务管理器「详细信息」结束这一行最后一列 PID 对应的旧 InsightFlow 进程。
2. 再执行一次端口检查。确认没有 `LISTENING` 行后，在 PyCharm 启动 `InsightFlow`。
3. 刷新 API 文档，确认 `/api/alerts/rules` 路由存在，再返回控制台管理告警规则。

## 数据库

应用使用 PostgreSQL 保存数据集登记、分析记录、账号、会话和归属。默认连接本机 `127.0.0.1:5433` 的 `insightflow` 数据库。内置演示数据可共享，私人数据和分析历史按账号隔离。控制台仍可导入 SQLite 格式的数据文件。

## 首页与登录

启动前后端后访问 `http://localhost:5173/`。通过右上角注册或登录，进入 `/console`。Vite 开发与预览服务会代理同源的 `/api` 请求。部署前端构建产物时，将 `/api` 反向代理到 FastAPI，并让其余前端路由回退到 `index.html`。HTTPS 部署设置 `INSIGHTFLOW_SECURE_COOKIE=1`。

Compose 将容器内的 `5432` 映射到本机 `127.0.0.1:5433`。若当前 PowerShell 未识别 `docker`，可以用 `& "$env:LOCALAPPDATA\Programs\DockerDesktop\resources\bin\docker.exe" compose up -d --wait postgres`。需要连接其他 PostgreSQL 实例时，参考 `backend/.env.example` 设置 `DATABASE_URL`。当前示例 PostgreSQL 密码仅用于本地开发。

PostgreSQL 在容器内使用 `/var/lib/postgresql/data`，由 Compose 命名卷持久保存。可用 `docker inspect insightflow-postgres --format '{{json .Mounts}}'` 查看实际卷名和挂载路径。Docker Desktop 的 Windows 磁盘映像位置可在 Settings → Resources → Advanced 的 Disk image location 查看。上传的 CSV 原文件仍由应用保存在项目的 `data/uploads/`。

## 生产部署

完整容器部署、HTTPS Cookie 配置、数据库及上传文件持久化步骤见[项目说明](../README.md)。`/api/health` 检查进程状态，`/api/ready` 检查数据库连接。设置 `DATABASE_URL` 后，连接池会在使用连接前检查其有效性，新建数据库连接的超时为 5 秒。

