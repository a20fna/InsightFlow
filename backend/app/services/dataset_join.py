import json

import pandas as pd
from fastapi import HTTPException

from ..schemas import DatasetJoinRequest
from .datasets import load_dataset


MAX_JOIN_ROWS = 50_000
MAX_JOIN_BYTES = 25 * 1024 * 1024


def join_datasets(request: DatasetJoinRequest, user_id: int) -> tuple[pd.DataFrame, dict[str, int]]:
    if request.left_dataset_id == request.right_dataset_id:
        raise HTTPException(status_code=422, detail="请选择两个不同的数据集。")
    left, _ = load_dataset(request.left_dataset_id, user_id)
    right, _ = load_dataset(request.right_dataset_id, user_id)
    if len(left) > MAX_JOIN_ROWS or len(right) > MAX_JOIN_ROWS:
        raise HTTPException(status_code=413, detail="关联的每个数据集最多支持 50,000 行。")
    left = left.rename(columns=str)
    right = right.rename(columns=str)
    if not left.columns.is_unique or not right.columns.is_unique:
        raise HTTPException(status_code=422, detail="数据集包含同名字段，请先调整字段名。")
    if request.left_key not in left.columns or request.right_key not in right.columns:
        raise HTTPException(status_code=422, detail="关联字段已不存在，请重新选择。")

    # The lookup side must have unique keys to avoid multiplying the main table's measures.
    lookup = right.loc[right[request.right_key].notna()].set_index(request.right_key)
    if not lookup.index.is_unique:
        raise HTTPException(status_code=422, detail="关联表的键值重复。请选择唯一字段，或先清理重复记录。")
    if not len(lookup.columns):
        raise HTTPException(status_code=422, detail="关联表需要至少一个可补充的字段。")

    used_names = {field.casefold() for field in left.columns}
    names = {}
    for field in lookup.columns:
        candidate = field
        if candidate.casefold() in used_names:
            candidate = f"关联_{field}"
            suffix = 2
            while candidate.casefold() in used_names:
                candidate = f"关联_{field}_{suffix}"
                suffix += 1
        names[field] = candidate
        used_names.add(candidate.casefold())
    lookup = lookup.rename(columns=names)

    left_keys = left[request.left_key]
    matched_rows = int((left_keys.notna() & left_keys.isin(lookup.index)).sum())
    try:
        joined = left.join(lookup, on=request.left_key, how=request.how, validate="many_to_one", sort=False)
    except (TypeError, ValueError) as error:
        raise HTTPException(status_code=422, detail="两侧关联字段的类型不兼容，请选择类型一致的字段。") from error
    return joined, {"left_rows": len(left), "matched_rows": matched_rows, "unmatched_rows": len(left) - matched_rows}


def join_preview(frame: pd.DataFrame, counts: dict[str, int]) -> dict[str, object]:
    return {
        "columns": list(frame.columns),
        "rows": json.loads(frame.head(5).to_json(orient="records", date_format="iso")),
        "total_rows": len(frame),
        **counts,
    }
