from fastapi import APIRouter, HTTPException
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from ..database import engine


router = APIRouter()


@router.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok", "service": "insightflow-api"}


@router.get("/api/ready")
def ready() -> dict[str, str]:
    """部署探针需要同时确认数据库可用，异常细节仅由服务端处理。"""
    try:
        with engine.connect() as connection:
            connection.execute(text("SELECT 1"))
    except SQLAlchemyError as error:
        raise HTTPException(status_code=503, detail="数据库暂不可用") from error
    return {"status": "ready", "service": "insightflow-api"}
