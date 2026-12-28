# InsightFlow

面向业务数据的自然语言分析与决策平台。用户导入数据后，可以生成指标、图表、可追溯分析结果和报告，并配置指标告警、仪表盘及定时分析。

## 核心功能

- CSV、Excel、SQLite 文件导入，Excel 工作表选择和 PostgreSQL 只读快照导入。
- 数据质量分析、清洗、筛选、排序、关联和个人数据视图。
- 自然语言分组统计、日期趋势、条件筛选和排名。问题超出本地规则时，界面提供反馈及可选模型调用。
- 分析历史分页搜索，HTML、浏览器打印 PDF、CSV 和 JSON 导出。
- 指标阈值规则、触发记录删除、未读状态及可选浏览器桌面通知。
- 可保存仪表盘、定时分析和团队共享空间。
- 真实账号与服务端会话，私人数据和分析历史按账号隔离。
- 首页提供三个免登录样例，样例结果由项目分析引擎预计算。

## 技术栈与目录

| 路径 | 用途 |
| --- | --- |
| `frontend/src/` | React、TypeScript 界面 |
| `backend/app/api/` | FastAPI 路由 |
| `backend/app/services/` | 数据处理、模型接入与定时任务 |
| `backend/app/analysis.py` | Pandas 自然语言分析规则 |
| `backend/app/database.py` | SQLAlchemy 模型及 PostgreSQL 连接 |
| `data/ecommerce_orders.csv` | 内置中文演示数据 |
| `docker-compose.yml` | 本地开发数据库 |
| `docker-compose.production.yml` | 完整版容器部署 |

应用元数据保存在 PostgreSQL，上传数据保存在 `data/uploads/`。导入的 SQLite 文件作为业务数据源读取。

## 本地开发

使用 Python 3.12、Node.js 22.12 及以上版本和 Docker Compose v2。部署镜像使用 Node.js 24。

在项目根目录运行以下 PowerShell 命令。

```powershell
docker compose up -d --wait postgres
python -m venv backend/.venv
.\backend\.venv\Scripts\python.exe -m pip install -r backend/requirements.txt
Copy-Item backend/.env.example backend/.env
.\backend\.venv\Scripts\python.exe -m uvicorn backend.app.main:app --env-file backend/.env --reload --host 127.0.0.1 --port 8020
```

另开一个终端启动前端。

```powershell
Set-Location frontend
npm ci
npm run dev
```

访问 `http://localhost:5173/`，API 文档位于 `http://127.0.0.1:8020/docs`。首次启动会建立数据表并登记演示数据。已有本地环境可直接启动服务。

`backend/.env` 由上述 `--env-file` 参数加载。PyCharm 运行时可以在运行配置中设置相同环境变量。

## 完整版 Docker 部署

部署采用同一主机上的 Nginx、FastAPI 和 PostgreSQL。Nginx 提供前端页面并将 `/api/` 请求转发到 API，浏览器通过同源 Cookie 维持登录。

### 1. 准备生产配置

复制配置并生成一段随机十六进制密码。

```powershell
Copy-Item .env.production.example .env.production
python -c "import secrets; print(secrets.token_hex(24))"
```

将生成值填入 `.env.production` 的 `POSTGRES_PASSWORD`。部署配置将其同时用于 PostgreSQL 初始化和 API 连接 URL，所以这里使用十六进制密码。

| 配置项 | 用途 |
| --- | --- |
| `POSTGRES_PASSWORD` | 新部署数据库的初始化密码 |
| `HTTP_PORT` | 主机回环地址上的 HTTP 端口，默认 8080 |
| `INSIGHTFLOW_SECURE_COOKIE` | HTTPS 使用 1，本机 HTTP 验证使用 0 |
| `OPENAI_API_KEY` | 可选模型密钥，留空时使用本地规则 |
| `OPENAI_BASE_URL`、`OPENAI_MODEL` | 可选模型服务地址和模型 |

修改配置文件中的数据库密码不会改变已有数据库卷里的账号密码。已有部署变更密码时，需要先同步修改数据库账号密码。

### 2. 构建和启动

```powershell
docker compose --env-file .env.production -f docker-compose.production.yml config --quiet
docker compose --env-file .env.production -f docker-compose.production.yml up -d --build --wait
docker compose --env-file .env.production -f docker-compose.production.yml ps
```

本机 HTTP 验证时，先把 `INSIGHTFLOW_SECURE_COOKIE` 设为 0，访问 `http://localhost:8080/`。检查注册登录、上传分析、报告导出及告警记录删除。

### 3. 接入 HTTPS

在部署平台或主机的 HTTPS 反向代理中，将域名转发到 `127.0.0.1:8080`。域名和证书生效后，把 `INSIGHTFLOW_SECURE_COOKIE` 设为 1，再执行同一条 `up -d --build --wait` 命令应用配置。

Compose 将网页端口绑定到主机回环地址。数据库和 API 通过容器内部网络通信。

### 4. 数据持久化与维护

- `insightflow-production_postgres-data` 保存账号、数据集登记、历史及告警。
- `insightflow-production_uploads` 保存导入与处理后的数据文件。
- 生产环境初次启动拥有独立数据库与演示数据。迁移本地账号或私人数据时，需要同时迁移数据库和上传文件，并保留相对路径。
- 更新代码后重新运行 `up -d --build --wait`。命名卷保留已有数据。
- 备份时暂停 API 写入，将 PostgreSQL 备份与上传卷一起保存。恢复时使用同一备份时点的两部分。
- `docker compose down -v` 会删除命名卷中的持久数据。
- API 内含定时分析线程，当前部署使用一个 API 进程。计划执行依赖 API 持续运行。

查看部署日志。

```powershell
docker compose --env-file .env.production -f docker-compose.production.yml logs --tail 100 api web
```

## 构建与上线验证

```powershell
.\backend\.venv\Scripts\python.exe -m compileall -q backend/app
Set-Location frontend
npm run build
```

- `/api/health` 返回进程状态。
- `/api/ready` 检查数据库连接，连接失败返回 HTTP 503。
- 部署后检查首页及直接刷新 `/login`、`/register` 和 `/console`。
- 验证注册、登录、上传、分析、历史、导出和告警删除，并用第二个账号检查私人数据隔离。
- 重启容器后确认账号、上传数据及分析历史仍然存在。

## 独立作品集静态版

静态版展示产品首页和预计算样例。完整版提供账号、上传和自由提问。

```powershell
.\backend\.venv\Scripts\python.exe -m backend.build_demo
Set-Location frontend
npm ci
npm run build:portfolio
```

将 `frontend/portfolio/` 内的内容上传到静态网站托管服务。

## 可选模型接入

默认模型服务为 GPTComing 的 OpenAI 兼容接口。配置环境变量后，只有用户在本地规则无法解析时确认调用，系统才发送请求。请求可能包含字段及约 25,000 字符内的数据内容，界面会告知发送范围。定时分析使用本地规则。

模型参数、数据导入边界及功能细节见 [后端说明](backend/README.md)。
