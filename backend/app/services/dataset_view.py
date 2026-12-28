import math

import pandas as pd
from fastapi import HTTPException

from ..analysis import is_metric_column, missing_mask
from ..schemas import DatasetFilter, DatasetView


def apply_filter(frame: pd.DataFrame, rule: DatasetFilter) -> pd.DataFrame:
    if rule.field is not None and rule.field not in frame.columns:
        raise HTTPException(422, "未找到指定字段，请重新打开预览。")
    text = rule.value.strip()
    op = rule.operator
    if op == "contains":
        if text:
            # 用户输入按普通文本匹配，保留原始索引用于定位数据行。
            mask = pd.Series(False, index=frame.index)
            for name in ([rule.field] if rule.field is not None else frame.columns):
                mask |= frame[name].astype("string").str.contains(text, case=False, regex=False, na=False)
            frame = frame.loc[mask]
    else:
        if rule.field is None:
            raise HTTPException(422, "请选择筛选字段。")
        col = frame[rule.field]
        missing = missing_mask(col)
        if op in {"missing", "present"}:
            mask = missing if op == "missing" else ~missing
        elif not text:
            raise HTTPException(422, "请输入筛选值。")
        elif is_metric_column(col):
            try:
                number = float(text)
                if not math.isfinite(number):
                    raise ValueError
            except ValueError:
                raise HTTPException(422, "请输入有效数字。") from None
            mask = ~missing & {"equals": col.eq, "gte": col.ge, "lte": col.le}[op](number)
        elif op == "equals":
            mask = col.astype("string").str.casefold().eq(text.casefold()).fillna(False)
        elif op in {"gte", "lte"}:
            dates = pd.to_datetime(col, format="mixed", errors="coerce", utc=True)
            if not dates.notna().any():
                raise HTTPException(422, "大小比较仅适用于数值或日期字段。")
            boundary = pd.to_datetime(text, format="mixed", errors="coerce", utc=True)
            if pd.isna(boundary):
                raise HTTPException(422, "请输入有效的日期时间。")
            mask = ~missing & (dates.ge(boundary) if op == "gte" else dates.le(boundary))
        else:
            raise HTTPException(422, "请选择有效的筛选方式。")
        frame = frame.loc[mask]
    return frame


def select_rows(frame: pd.DataFrame, view: DatasetView) -> pd.DataFrame:
    if view.sort is not None and view.sort not in frame.columns:
        raise HTTPException(422, "未找到指定字段，请重新打开预览。")

    # 新版条件逐条取交集，保留旧版单条件请求以兼容现有调用方。
    filters = view.filters or [DatasetFilter(field=view.field, operator=view.operator, value=view.value)]
    for rule in filters:
        frame = apply_filter(frame, rule)
    if view.sort is not None:
        # 同值保持原顺序，两种排序方向均将缺失值放在末尾。
        def sort_key(column):
            values = column.mask(missing_mask(column))
            if values.dtype == object:
                valid = values.dropna().astype("string")
                if len(valid) and valid.str.fullmatch(r"[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?").all():
                    return pd.to_numeric(values, errors="coerce")
                if len(valid) and valid.str.match(r"^\d{4}[-/]\d{1,2}[-/]\d{1,2}").all():
                    return pd.to_datetime(values, format="mixed", errors="coerce", utc=True)
                return values.astype("string")
            return values
        frame = frame.sort_values(view.sort, ascending=not view.descending, key=sort_key, kind="stable")
    return frame
