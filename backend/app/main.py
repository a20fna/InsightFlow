import json
from pathlib import Path

import pandas as pd
from fastapi import FastAPI

from .api import alerts, analyses, dashboards, datasets, health, schedules, workspaces
from .auth import router as auth_router
from .database import get_session, initialize_database, seed_demo_dataset
from .services.scheduler import start_scheduler, stop_scheduler


BASE_DIR = Path(__file__).resolve().parents[2]
DATA_FILE = BASE_DIR / "data" / "ecommerce_orders.csv"

app = FastAPI(
    title="InsightFlow API",
    version="0.2.0",
    description="面向业务数据的自然语言分析基础 API",
)
app.include_router(health.router)
app.include_router(auth_router)
app.include_router(datasets.router)
app.include_router(analyses.router)
app.include_router(alerts.router)
app.include_router(dashboards.router)
app.include_router(schedules.router)
app.include_router(workspaces.router)
app.include_router(workspaces.invitation_router)


@app.on_event("startup")
def setup_database() -> None:
    initialize_database()
    orders = pd.read_csv(DATA_FILE, encoding="utf-8-sig")
    with get_session() as session:
        seed_demo_dataset(session, len(orders), json.dumps(list(orders.columns), ensure_ascii=False))
    start_scheduler()


@app.on_event("shutdown")
def stop_background_scheduler() -> None:
    stop_scheduler()
