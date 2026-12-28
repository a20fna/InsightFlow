import math

import pandas as pd
from pandas.api.types import is_bool_dtype, is_datetime64_any_dtype

from ..analysis import MAX_QUESTION_LENGTH, is_identifier_field, is_metric_column, missing_mask, quoted_field


def profile_dataset(frame: pd.DataFrame) -> dict[str, object]:
    fields = []
    missing_total = 0
    for name, column in frame.items():
        valid = column[~missing_mask(column)]
        missing = len(frame) - len(valid)
        missing_total += missing
        counts = valid.value_counts()
        distinct = int((counts > 0).sum())
        token = quoted_field(name)
        actions = {}
        kind = "布尔" if is_bool_dtype(column) else "文本"
        summary = "—"
        if len(valid):
            summary = f"最常见 {str(counts.index[0])[:60]} · {counts.iloc[0]} 次"
            actions["去重数"] = f"统计 {token} 去重数，{token} 非空"
        if is_metric_column(column):
            kind = "数值"
            if len(valid):
                mean = float(valid.mean())
                summary = f"{valid.min()} ～ {valid.max()}"
                if math.isfinite(mean):
                    summary += f" · 均值 {mean:,.6g}"
                    if not is_identifier_field(name):
                        actions["平均值"] = f"统计 {token} 平均值"
        elif is_datetime64_any_dtype(column) or (
            len(valid) and valid.astype("string").str.match(r"^\d{4}[-/]\d{1,2}[-/]\d{1,2}").all()
            and pd.to_datetime(valid, format="mixed", errors="coerce", utc=True).notna().all()
        ):
            kind = "日期时间"
            if len(valid):
                dates = pd.to_datetime(valid, format="mixed", utc=True)
                summary = f"{dates.min()} ～ {dates.max()}"
        elif 1 < distinct <= 20:
            actions["分布"] = f"按 {token} 统计记录数，{token} 非空"
        if missing:
            actions["缺失行数"] = f"统计记录数，{token} 为空"
        fields.append({
            "name": str(name), "kind": kind, "missing": missing, "distinct": distinct,
            "summary": summary,
            "actions": {k: v for k, v in actions.items() if len(v) <= MAX_QUESTION_LENGTH},
        })
    return {
        "rows": len(frame), "missing": missing_total, "fields": fields,
        # 只计入与前面某行完全相同的后续记录。
        "duplicates": int(frame.duplicated().sum()),
    }
