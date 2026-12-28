from contextlib import closing
import sqlite3
from pathlib import Path

import pandas as pd
from fastapi import HTTPException
from sqlalchemy import select

from ..database import Dataset, DatasetOwner, WorkspaceDataset, WorkspaceMember, get_session


BASE_DIR = Path(__file__).resolve().parents[3]


def dataset_sheet(source: str) -> str | None:
    marker = "::"
    return source.split(marker, 1)[1] if marker in source else None


def read_dataset(path: Path, sheet_name: str | None = None) -> pd.DataFrame:
    suffix = path.suffix.lower()
    try:
        if suffix == ".csv":
            return pd.read_csv(path, encoding="utf-8-sig")
        if suffix == ".json":
            # Internal join snapshots retain string identifiers such as "001".
            return pd.read_json(path, orient="split", dtype=False, convert_dates=False)
        if suffix == ".xlsx":
            return pd.read_excel(path, sheet_name=sheet_name or 0, engine="openpyxl")
        if suffix in {".db", ".sqlite", ".sqlite3"}:
            with closing(sqlite3.connect(path)) as connection:
                tables = pd.read_sql_query(
                    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
                    connection,
                )["name"].tolist()
                if not tables:
                    raise HTTPException(status_code=422, detail="SQLite 文件中没有可读取的数据表")
                selected_table = sheet_name or tables[0]
                if selected_table not in tables:
                    raise HTTPException(status_code=422, detail="所选 SQLite 数据表不存在，请重新导入")
                table_name = selected_table.replace('"', '""')
                return pd.read_sql_query(f'SELECT * FROM "{table_name}"', connection)
    except HTTPException:
        raise
    except (
        UnicodeDecodeError, pd.errors.ParserError, pd.errors.EmptyDataError,
        ValueError, ImportError, sqlite3.DatabaseError,
    ) as error:
        raise HTTPException(
            status_code=422,
            detail="无法读取数据文件，请检查文件格式、编码或 SQLite 完整性",
        ) from error
    raise HTTPException(status_code=415, detail="支持 CSV、XLSX 和 SQLite 文件")


def dataset_path(source: str) -> Path:
    path = (BASE_DIR / source.split("::", 1)[0]).resolve()
    if not path.is_file() or BASE_DIR not in path.parents:
        raise HTTPException(status_code=404, detail="数据文件不存在")
    return path


def get_visible_dataset(session, dataset_id: str, user_id: int) -> Dataset:
    owner = session.get(DatasetOwner, dataset_id) if dataset_id != "ecommerce-orders" else None
    shared = session.scalar(
        select(WorkspaceDataset.workspace_id)
        .join(WorkspaceMember, WorkspaceMember.workspace_id == WorkspaceDataset.workspace_id)
        .where(WorkspaceDataset.dataset_id == dataset_id, WorkspaceMember.user_id == user_id)
        .limit(1)
    )
    if dataset_id == "ecommerce-orders" or (owner is not None and owner.user_id == user_id) or shared is not None:
        dataset = session.get(Dataset, dataset_id)
        if dataset is not None:
            return dataset
    raise HTTPException(status_code=404, detail="找不到指定数据集")


def load_dataset(dataset_id: str, user_id: int) -> tuple[pd.DataFrame, str]:
    with get_session() as session:
        dataset = get_visible_dataset(session, dataset_id, user_id)
        source_path = dataset_path(dataset.source)
        sheet_name = dataset_sheet(dataset.source)
    return read_dataset(source_path, sheet_name), dataset_id
