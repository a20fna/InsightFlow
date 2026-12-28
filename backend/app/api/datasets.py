import json
from contextlib import closing
from io import BytesIO
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import uuid

import pandas as pd
from fastapi import APIRouter, File, Form, HTTPException, Query, Response, UploadFile
from openpyxl import load_workbook
from sqlalchemy import create_engine, func, select, text
from sqlalchemy.engine import URL
from sqlalchemy.pool import NullPool

from ..analysis import suggest_questions
from ..services.dataset_profile import profile_dataset
from ..auth import AppAction, CurrentUser
from ..database import Dataset, DatasetOwner, DatasetViewPreset, ScheduledAnalysis, Workspace, WorkspaceDataset, WorkspaceMember, get_session
from ..schemas import CleaningCreate, CleaningRules, DatasetExportCreate, DatasetRenameRequest, DatasetView, DatasetViewCreate, DatasetViewPresetCreate
from ..services.dataset_view import select_rows
from ..services.cleaning import apply_cleaning, cleaning_preview
from ..schemas import DatasetJoinCreate, DatasetJoinRequest, PostgreSQLImportRequest, PostgreSQLTableRequest
from ..services.dataset_join import MAX_JOIN_BYTES, join_datasets, join_preview
from ..services.datasets import BASE_DIR, dataset_path, dataset_sheet, get_visible_dataset, load_dataset, read_dataset


router = APIRouter(prefix="/api/datasets")

MAX_POSTGRES_ROWS = 50_000
MAX_POSTGRES_CSV_BYTES = 25 * 1024 * 1024
MAX_FILTERED_EXPORT_BYTES = 25 * 1024 * 1024
MAX_DATASET_VIEW_PRESETS = 50


def postgres_engine(request: PostgreSQLTableRequest):
    url = URL.create(
        "postgresql+psycopg",
        username=request.username,
        password=request.password.get_secret_value(),
        host=request.host,
        port=request.port,
        database=request.database,
    )
    return create_engine(
        url,
        poolclass=NullPool,
        connect_args={"connect_timeout": 5, "options": "-c default_transaction_read_only=on -c statement_timeout=15000"},
    )


def postgres_connection_error(error: Exception) -> HTTPException:
    # Driver errors can include connection details, so return a generic message only.
    return HTTPException(status_code=422, detail="无法连接 PostgreSQL 或读取对象，请检查连接参数、权限和网络。")


@router.post("/postgres/tables", dependencies=[AppAction])
def list_postgres_tables(request: PostgreSQLTableRequest, user: CurrentUser) -> list[dict[str, str]]:
    engine = postgres_engine(request)
    try:
        with engine.connect() as connection:
            rows = connection.execute(text(
                "SELECT table_schema, table_name FROM information_schema.tables "
                "WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema') "
                "ORDER BY table_schema, table_name LIMIT 500"
            )).all()
        return [{"schema": row.table_schema, "table": row.table_name} for row in rows]
    except Exception as error:
        raise postgres_connection_error(error) from error
    finally:
        engine.dispose()


@router.post("/postgres/import", dependencies=[AppAction])
def import_postgres_table(request: PostgreSQLImportRequest, user: CurrentUser) -> dict[str, object]:
    if not request.schema_name.strip() or not request.table_name.strip():
        raise HTTPException(status_code=422, detail="请选择有效的 schema 和数据表")
    quoted_schema = '"' + request.schema_name.replace('"', '""') + '"'
    quoted_table = '"' + request.table_name.replace('"', '""') + '"'
    query = text(f"SELECT * FROM {quoted_schema}.{quoted_table} LIMIT :row_limit")
    engine = postgres_engine(request)
    try:
        with engine.connect() as connection:
            frame = pd.read_sql_query(query, connection, params={"row_limit": MAX_POSTGRES_ROWS + 1})
    except Exception as error:
        raise postgres_connection_error(error) from error
    finally:
        engine.dispose()

    if frame.empty or len(frame.columns) < 2:
        raise HTTPException(status_code=422, detail="所选数据表至少需要一行数据和两个字段")
    if len(frame) > MAX_POSTGRES_ROWS:
        raise HTTPException(status_code=413, detail=f"单次快照最多支持 {MAX_POSTGRES_ROWS:,} 行，请先在源数据库筛选数据。")

    dataset_id = str(uuid.uuid4())
    stored_path = BASE_DIR / "data" / "uploads" / f"{dataset_id}.csv"
    csv_content = frame.to_csv(index=False).encode("utf-8-sig")
    if len(csv_content) > MAX_POSTGRES_CSV_BYTES:
        raise HTTPException(status_code=413, detail="CSV 快照超过 25 MB，请先在源数据库筛选数据。")
    stored_path.parent.mkdir(parents=True, exist_ok=True)
    stored_path.write_bytes(csv_content)
    try:
        record = Dataset(
            id=dataset_id,
            name=f"{request.database}.{request.schema_name}.{request.table_name}"[:160],
            source=f"data/uploads/{stored_path.name}",
            row_count=len(frame),
            columns_json=json.dumps(list(frame.columns), ensure_ascii=False),
        )
        with get_session() as session:
            session.add(record)
            session.flush()
            session.add(DatasetOwner(dataset_id=record.id, user_id=user.id))
            session.commit()
            return {
                "id": record.id,
                "name": record.name,
                "rows": len(frame),
                "columns": list(frame.columns),
                "source_type": "postgresql_snapshot",
                "source_table": f"{request.schema_name}.{request.table_name}",
                "updated_at": record.created_at.isoformat(),
            }
    except Exception:
        stored_path.unlink(missing_ok=True)
        raise


@router.get("")
def list_datasets(user: CurrentUser) -> list[dict[str, object]]:
    with get_session() as session:
        owned = select(DatasetOwner.dataset_id).where(DatasetOwner.user_id == user.id)
        shared = select(WorkspaceDataset.dataset_id).join(
            WorkspaceMember, WorkspaceMember.workspace_id == WorkspaceDataset.workspace_id,
        ).where(WorkspaceMember.user_id == user.id)
        records = session.scalars(select(Dataset).where(
            (Dataset.id == "ecommerce-orders") | Dataset.id.in_(owned) | Dataset.id.in_(shared),
        ).order_by(Dataset.created_at)).all()
        result = []
        for row in records:
            owner = session.get(DatasetOwner, row.id) if row.id != "ecommerce-orders" else None
            frame = read_dataset(dataset_path(row.source), dataset_sheet(row.source))
            result.append({
                "id": row.id,
                "name": row.name,
                "source": row.source,
                "sheet_name": dataset_sheet(row.source) if Path(row.source.split("::", 1)[0]).suffix.lower() == ".xlsx" else None,
                "table_name": dataset_sheet(row.source) if Path(row.source.split("::", 1)[0]).suffix.lower() in {".db", ".sqlite", ".sqlite3"} else None,
                "rows": len(frame),
                "columns": list(frame.columns),
                "can_delete": owner is not None and owner.user_id == user.id,
                "updated_at": row.created_at.isoformat(),
            })
        return result


@router.patch("/{dataset_id}", dependencies=[AppAction])
def rename_dataset(dataset_id: str, request: DatasetRenameRequest, user: CurrentUser) -> dict[str, str]:
    name = request.name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="数据集名称不能为空")
    if dataset_id == "ecommerce-orders":
        raise HTTPException(status_code=409, detail="内置演示数据集不能重命名")
    with get_session() as session:
        owner = session.get(DatasetOwner, dataset_id)
        if owner is None or owner.user_id != user.id:
            raise HTTPException(status_code=404, detail="找不到可重命名的数据集")
        dataset = session.scalar(select(Dataset).where(Dataset.id == dataset_id).with_for_update())
        if dataset is None:
            raise HTTPException(status_code=404, detail="找不到可重命名的数据集")
        dataset.name = name
        session.commit()
        return {"id": dataset.id, "name": dataset.name}


@router.post("/sheets", dependencies=[AppAction])
async def list_excel_sheets(file: UploadFile = File(...)) -> dict[str, list[str]]:
    suffix = Path(file.filename or "").suffix.lower()
    if suffix not in {".xlsx", ".db", ".sqlite", ".sqlite3"}:
        raise HTTPException(status_code=415, detail="表选择仅适用于 Excel 或 SQLite 文件")
    content = await file.read(10 * 1024 * 1024 + 1)
    if len(content) > 10 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="文件大小不能超过 10 MB")
    try:
        if suffix == ".xlsx":
            workbook = load_workbook(BytesIO(content), read_only=True, data_only=True)
            tables = workbook.sheetnames
            workbook.close()
        else:
            with TemporaryDirectory(prefix="insightflow-table-probe-") as directory:
                temporary = Path(directory) / f"workbook{suffix}"
                temporary.write_bytes(content)
                with closing(sqlite3.connect(temporary)) as connection:
                    tables = pd.read_sql_query(
                        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
                        connection,
                    )["name"].tolist()
        return {"tables": tables}
    except Exception as error:
        raise HTTPException(status_code=422, detail="无法读取文件中的工作表或数据表，请检查文件格式") from error


@router.post("/upload", dependencies=[AppAction])
async def upload_dataset(
    user: CurrentUser,
    file: UploadFile = File(...),
    sheet_name: str | None = Form(default=None, max_length=160),
    table_name: str | None = Form(default=None, max_length=160),
) -> dict[str, object]:
    suffix = Path(file.filename or "").suffix.lower()
    if suffix not in {".csv", ".xlsx", ".db", ".sqlite", ".sqlite3"}:
        raise HTTPException(status_code=415, detail="支持 CSV、XLSX 和 SQLite 文件")
    content = await file.read(10 * 1024 * 1024 + 1)
    if len(content) > 10 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="文件大小不能超过 10 MB")

    dataset_id = str(uuid.uuid4())
    upload_dir = BASE_DIR / "data" / "uploads"
    upload_dir.mkdir(parents=True, exist_ok=True)
    stored_name = f"{dataset_id}{suffix}"
    stored_path = upload_dir / stored_name
    stored_path.write_bytes(content)

    try:
        if suffix == ".xlsx":
            workbook = load_workbook(stored_path, read_only=True, data_only=True)
            available_sheets = workbook.sheetnames
            workbook.close()
            if not available_sheets:
                raise HTTPException(status_code=422, detail="Excel 文件中没有工作表")
            sheet_name = sheet_name or available_sheets[0]
            if sheet_name not in available_sheets:
                raise HTTPException(status_code=422, detail="所选工作表不存在，请重新选择")
            if table_name:
                raise HTTPException(status_code=422, detail="Excel 文件不能指定 SQLite 数据表")
        elif suffix in {".db", ".sqlite", ".sqlite3"}:
            if sheet_name:
                raise HTTPException(status_code=422, detail="SQLite 文件不能指定 Excel 工作表")
            with closing(sqlite3.connect(stored_path)) as connection:
                available_tables = pd.read_sql_query(
                    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
                    connection,
                )["name"].tolist()
            if not available_tables:
                raise HTTPException(status_code=422, detail="SQLite 文件中没有可读取的数据表")
            table_name = table_name or available_tables[0]
            if table_name not in available_tables:
                raise HTTPException(status_code=422, detail="所选 SQLite 数据表不存在，请重新选择")
        elif sheet_name or table_name:
            raise HTTPException(status_code=422, detail="CSV 文件不能指定工作表或数据表")
        selection = sheet_name or table_name
        frame = read_dataset(stored_path, selection)
        if frame.empty or len(frame.columns) < 2:
            raise HTTPException(status_code=422, detail="数据文件至少需要一行数据和两个字段")
        record = Dataset(
            id=dataset_id,
            name=Path(file.filename).stem[:160],
            source=f"data/uploads/{stored_name}::{selection}" if selection else f"data/uploads/{stored_name}",
            row_count=len(frame),
            columns_json=json.dumps(list(frame.columns), ensure_ascii=False),
        )
        with get_session() as session:
            session.add(record)
            session.flush()
            session.add(DatasetOwner(dataset_id=record.id, user_id=user.id))
            session.commit()
            return {
                "id": record.id,
                "name": record.name,
                "source": record.source,
                "sheet_name": sheet_name,
                "table_name": table_name,
                "rows": record.row_count,
                "columns": json.loads(record.columns_json),
                "updated_at": record.created_at.isoformat(),
            }
    except Exception:
        stored_path.unlink(missing_ok=True)
        raise


@router.post("/join/preview", dependencies=[AppAction])
def preview_dataset_join(request: DatasetJoinRequest, user: CurrentUser) -> dict[str, object]:
    frame, counts = join_datasets(request, user.id)
    return join_preview(frame, counts)


@router.post("/join", status_code=201, dependencies=[AppAction])
def create_dataset_join(request: DatasetJoinCreate, user: CurrentUser) -> dict[str, object]:
    name = request.name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="请输入关联数据集的名称。")
    frame, _ = join_datasets(request, user.id)
    if frame.empty:
        raise HTTPException(status_code=422, detail="没有匹配记录，请调整字段或选择保留主表全部行。")
    return save_snapshot(frame, name, user.id)


@router.post("/{dataset_id}/clean/preview", dependencies=[AppAction])
def preview_cleaning(dataset_id: str, rules: CleaningRules, user: CurrentUser,
                     page: int = Query(1, ge=1), retained: bool = False) -> dict:
    frame, _ = load_dataset(dataset_id, user.id)
    return cleaning_preview(frame, rules, page, retained)


@router.post("/{dataset_id}/clean", status_code=201, dependencies=[AppAction])
def create_clean_dataset(dataset_id: str, rules: CleaningCreate, user: CurrentUser) -> dict:
    name = rules.name.strip()
    if not name:
        raise HTTPException(422, "请输入新数据集名称。")
    frame, _ = load_dataset(dataset_id, user.id)
    result = apply_cleaning(frame, rules)
    removed = result.removed
    if not removed.any() and not result.filled.any():
        raise HTTPException(422, "没有符合清洗规则的记录。")
    if removed.all():
        raise HTTPException(422, "清洗后没有剩余记录，请调整规则。")
    return save_snapshot(result.frame.loc[~removed], name, user.id)


def save_snapshot(frame: pd.DataFrame, name: str, user_id: int) -> dict:
    content = frame.to_json(orient="split", index=False, force_ascii=False, date_format="iso",
                            date_unit="ns", double_precision=15).encode("utf-8")
    if len(content) > MAX_JOIN_BYTES:
        raise HTTPException(status_code=413, detail="数据集快照超过 25 MB，请先缩小数据集。")

    dataset_id = str(uuid.uuid4())
    source = f"data/uploads/{dataset_id}.json"
    path = BASE_DIR / source
    columns = list(frame.columns)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
        record = Dataset(id=dataset_id, name=name, source=source, row_count=len(frame),
                         columns_json=json.dumps(columns, ensure_ascii=False))
        with get_session() as session:
            session.add(record)
            session.flush()
            session.add(DatasetOwner(dataset_id=dataset_id, user_id=user_id))
            session.commit()
    except Exception:
        path.unlink(missing_ok=True)
        raise
    return {"id": dataset_id, "name": name, "rows": len(frame), "columns": columns}


@router.get("/{dataset_id}/questions")
def dataset_questions(dataset_id: str, user: CurrentUser) -> list[str]:
    frame, _ = load_dataset(dataset_id, user.id)
    return suggest_questions(frame)


@router.get("/{dataset_id}/profile")
def dataset_profile(dataset_id: str, user: CurrentUser) -> dict[str, object]:
    frame, _ = load_dataset(dataset_id, user.id)
    return profile_dataset(frame)


@router.post("/{dataset_id}/browse", dependencies=[AppAction])
def browse_dataset(dataset_id: str, view: DatasetView, user: CurrentUser,
                   page: int = Query(1, ge=1), size: int = Query(20, ge=1, le=100)) -> dict:
    frame, _ = load_dataset(dataset_id, user.id)
    frame = frame.reset_index(drop=True)
    matched = select_rows(frame, view)
    start = (page - 1) * size
    visible = matched.iloc[start:start + size]
    return {
        "total": len(matched),
        "numbers": (visible.index + 1).tolist(),
        "rows": json.loads(visible.to_json(orient="records", date_format="iso", double_precision=15)),
    }


def safe_csv_cell(value: object) -> object:
    # Spreadsheet software treats cells beginning with formula markers as executable expressions.
    if isinstance(value, str) and value.lstrip(" \t\r\n").startswith(("=", "+", "-", "@")):
        return "'" + value
    return value


def csv_content(frame: pd.DataFrame) -> bytes:
    safe_frame = frame.apply(lambda column: column.map(safe_csv_cell))
    safe_frame.columns = [safe_csv_cell(str(column)) for column in safe_frame.columns]
    return ("\ufeff" + safe_frame.to_csv(index=False, lineterminator="\r\n")).encode("utf-8")


@router.get("/{dataset_id}/download.csv", dependencies=[AppAction])
def download_dataset_csv(dataset_id: str, user: CurrentUser) -> Response:
    frame, _ = load_dataset(dataset_id, user.id)
    content = csv_content(frame)
    if len(content) > MAX_FILTERED_EXPORT_BYTES:
        raise HTTPException(status_code=413, detail="完整数据集导出超过 25 MB，请使用筛选导出缩小范围。")
    return Response(
        content=content,
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="insightflow-dataset.csv"', "Cache-Control": "no-store"},
    )


@router.post("/{dataset_id}/export.csv", dependencies=[AppAction])
def export_filtered_dataset(dataset_id: str, request: DatasetExportCreate, user: CurrentUser) -> Response:
    frame, _ = load_dataset(dataset_id, user.id)
    if len(set(request.columns)) != len(request.columns) or any(column not in frame.columns for column in request.columns):
        raise HTTPException(status_code=422, detail="导出字段无效，请重新选择字段。")
    matched = select_rows(frame, request)
    content = csv_content(matched.loc[:, request.columns].copy())
    if len(content) > MAX_FILTERED_EXPORT_BYTES:
        raise HTTPException(status_code=413, detail="筛选结果超过 25 MB，请缩小筛选范围后导出。")
    return Response(
        content=content,
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="insightflow-filtered.csv"', "Cache-Control": "no-store"},
    )


def preset_view(preset: DatasetViewPreset) -> dict[str, object]:
    try:
        definition = json.loads(preset.definition_json)
    except (TypeError, json.JSONDecodeError):
        definition = {}
    if not isinstance(definition, dict):
        definition = {}
    return {
        "id": preset.id,
        "name": preset.name,
        "filters": definition.get("filters", []),
        "field": definition.get("field"),
        "operator": definition.get("operator", "contains"),
        "value": definition.get("value", ""),
        "sort": definition.get("sort"),
        "descending": bool(definition.get("descending", False)),
        "columns": definition.get("columns", []),
        "created_at": preset.created_at.isoformat(),
    }


@router.get("/{dataset_id}/views")
def list_dataset_view_presets(dataset_id: str, user: CurrentUser) -> list[dict[str, object]]:
    with get_session() as session:
        get_visible_dataset(session, dataset_id, user.id)
        presets = session.scalars(
            select(DatasetViewPreset)
            .where(DatasetViewPreset.dataset_id == dataset_id, DatasetViewPreset.user_id == user.id)
            .order_by(DatasetViewPreset.created_at.desc(), DatasetViewPreset.id.desc())
            .limit(MAX_DATASET_VIEW_PRESETS)
        ).all()
        return [preset_view(preset) for preset in presets]


@router.post("/{dataset_id}/views", status_code=201, dependencies=[AppAction])
def create_dataset_view_preset(dataset_id: str, request: DatasetViewPresetCreate, user: CurrentUser) -> dict[str, object]:
    name = request.name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="保存视图名称不能为空")
    frame, _ = load_dataset(dataset_id, user.id)
    if len(set(request.columns)) != len(request.columns) or any(column not in frame.columns for column in request.columns):
        raise HTTPException(status_code=422, detail="保存视图包含无效字段，请重新选择字段")
    # Validate field names and comparison values before persisting a preset that cannot be applied.
    select_rows(frame, request)
    with get_session() as session:
        count = session.scalar(select(func.count(DatasetViewPreset.id)).where(
            DatasetViewPreset.dataset_id == dataset_id,
            DatasetViewPreset.user_id == user.id,
        )) or 0
        if count >= MAX_DATASET_VIEW_PRESETS:
            raise HTTPException(status_code=409, detail=f"每个数据集最多保存 {MAX_DATASET_VIEW_PRESETS} 个视图，请先删除不再使用的视图。")
        preset = DatasetViewPreset(
            dataset_id=dataset_id,
            user_id=user.id,
            name=name,
            definition_json=json.dumps({
                **DatasetView.model_validate(request).model_dump(),
                "columns": request.columns,
            }, ensure_ascii=False),
        )
        session.add(preset)
        session.commit()
        return preset_view(preset)


@router.put("/{dataset_id}/views/{view_id}", dependencies=[AppAction])
def update_dataset_view_preset(dataset_id: str, view_id: int, request: DatasetViewPresetCreate,
                               user: CurrentUser) -> dict[str, object]:
    name = request.name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="保存视图名称不能为空")
    frame, _ = load_dataset(dataset_id, user.id)
    if len(set(request.columns)) != len(request.columns) or any(column not in frame.columns for column in request.columns):
        raise HTTPException(status_code=422, detail="保存视图包含无效字段，请重新选择字段")
    select_rows(frame, request)
    with get_session() as session:
        preset = session.scalar(select(DatasetViewPreset).where(
            DatasetViewPreset.id == view_id,
            DatasetViewPreset.dataset_id == dataset_id,
            DatasetViewPreset.user_id == user.id,
        ).with_for_update())
        if preset is None:
            raise HTTPException(status_code=404, detail="找不到指定保存视图")
        preset.name = name
        preset.definition_json = json.dumps({
            **DatasetView.model_validate(request).model_dump(),
            "columns": request.columns,
        }, ensure_ascii=False)
        session.commit()
        return preset_view(preset)


@router.delete("/{dataset_id}/views/{view_id}", status_code=204, dependencies=[AppAction])
def delete_dataset_view_preset(dataset_id: str, view_id: int, user: CurrentUser) -> None:
    with get_session() as session:
        preset = session.scalar(select(DatasetViewPreset).where(
            DatasetViewPreset.id == view_id,
            DatasetViewPreset.dataset_id == dataset_id,
            DatasetViewPreset.user_id == user.id,
        ).with_for_update())
        if preset is None:
            raise HTTPException(status_code=404, detail="找不到指定保存视图")
        session.delete(preset)
        session.commit()


@router.post("/{dataset_id}/subset", status_code=201, dependencies=[AppAction])
def create_subset(dataset_id: str, view: DatasetViewCreate, user: CurrentUser) -> dict:
    if not view.name.strip():
        raise HTTPException(422, "请输入数据集名称。")
    frame, _ = load_dataset(dataset_id, user.id)
    matched = select_rows(frame, view)
    if matched.empty:
        raise HTTPException(422, "没有可保存的记录。")
    return save_snapshot(matched, view.name.strip(), user.id)


@router.get("/{dataset_id}/preview")
def preview_dataset(dataset_id: str, user: CurrentUser) -> dict[str, object]:
    with get_session() as session:
        dataset = get_visible_dataset(session, dataset_id, user.id)
        path = dataset_path(dataset.source)
        name = dataset.name
        sheet_name = dataset_sheet(dataset.source)
        frame = read_dataset(path, sheet_name)
    return {
        "name": name,
        "columns": list(frame.columns),
        "rows": json.loads(frame.head(20).to_json(orient="records", date_format="iso")),
        "total_rows": len(frame),
    }


@router.delete("/{dataset_id}", dependencies=[AppAction])
def delete_dataset(dataset_id: str, user: CurrentUser) -> dict[str, str]:
    if dataset_id == "ecommerce-orders":
        raise HTTPException(status_code=409, detail="演示数据集不能删除")
    with get_session() as session:
        owner = session.get(DatasetOwner, dataset_id)
        if owner is None or owner.user_id != user.id:
            raise HTTPException(status_code=404, detail="找不到可删除的数据集")
        dataset = get_visible_dataset(session, dataset_id, user.id)
        session.refresh(dataset, with_for_update=True)
        references = session.scalars(
            select(ScheduledAnalysis.name)
            .where(ScheduledAnalysis.dataset_id == dataset_id)
            .order_by(ScheduledAnalysis.name, ScheduledAnalysis.id)
            .with_for_update()
        ).all()
        workspace_names = session.scalars(
            select(Workspace.name)
            .join(WorkspaceDataset, WorkspaceDataset.workspace_id == Workspace.id)
            .where(WorkspaceDataset.dataset_id == dataset_id)
        ).all()
        if references or workspace_names:
            plan_names = "、".join(dict.fromkeys(references))
            details = []
            if plan_names:
                details.append(f"定时计划「{plan_names}」")
            if workspace_names:
                details.append(f"协作空间「{'、'.join(workspace_names)}」")
            raise HTTPException(
                status_code=409,
                detail=f"数据集正被{'和'.join(details)}使用。请先解除这些引用，再删除数据集。",
            )
        path = dataset_path(dataset.source)
        session.delete(owner)
        session.flush()
        session.delete(dataset)
        session.commit()
    path.unlink(missing_ok=True)
    return {"id": dataset_id, "status": "deleted"}
