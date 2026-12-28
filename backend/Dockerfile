FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app
COPY backend/requirements.txt backend/requirements.txt
RUN pip install --no-cache-dir -r backend/requirements.txt

COPY backend/app backend/app
COPY data/ecommerce_orders.csv data/ecommerce_orders.csv
# 使用固定 UID，上传目录挂载命名卷后由应用用户持有。
RUN groupadd --gid 10001 insightflow \
    && useradd --uid 10001 --gid insightflow --no-create-home insightflow \
    && mkdir -p data/uploads \
    && chown -R insightflow:insightflow data
USER insightflow

EXPOSE 8020
# 单进程同时运行 API 和现有定时分析线程。
CMD ["python", "-m", "uvicorn", "backend.app.main:app", "--host", "0.0.0.0", "--port", "8020"]
