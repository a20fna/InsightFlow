import json
import math
from dataclasses import dataclass

import pandas as pd
from fastapi import HTTPException

from ..analysis import is_metric_column, missing_mask
from ..schemas import CleaningRules


@dataclass
class CleaningResult:
    frame: pd.DataFrame
    missing: pd.Series
    duplicates: pd.Series
    removed: pd.Series
    filled: pd.Series


def fill_value(valid: pd.Series, rules: CleaningRules):
    if rules.strategy != "custom" and valid.empty:
        raise HTTPException(422, "保留记录中没有可参考的有效值，请使用自定义填充。")
    if rules.strategy == "mode":
        return valid.value_counts().idxmax()
    if rules.strategy == "custom":
        value = rules.replacement.strip()
        if not value:
            raise HTTPException(422, "请输入填充值。")
        if pd.api.types.is_bool_dtype(valid):
            if value.lower() not in {"true", "false"}:
                raise HTTPException(422, "布尔字段请填入 true 或 false。")
            return value.lower() == "true"
        if pd.api.types.is_datetime64_any_dtype(valid):
            try:
                date = pd.Timestamp(value)
                if pd.isna(date) or date.tz is not None:
                    raise ValueError
                return date
            except (ValueError, OverflowError):
                raise HTTPException(422, "请输入有效日期，例如 2026-12-17。") from None
        if not is_metric_column(valid):
            return value
        try:
            number = float(value)
        except ValueError:
            raise HTTPException(422, "数值字段请填入数字。") from None
    else:
        if not is_metric_column(valid):
            raise HTTPException(422, "均值和中位数只适用于数值字段。")
        number = valid.mean() if rules.strategy == "mean" else valid.median()
    if not math.isfinite(number):
        raise HTTPException(422, "请使用有限数值。")
    return number


def apply_cleaning(frame: pd.DataFrame, rules: CleaningRules) -> CleaningResult:
    if not rules.missing and not rules.duplicates:
        raise HTTPException(422, "请至少选择一项清洗规则。")
    for field in (rules.key if rules.duplicates else None, rules.field if rules.missing else None):
        if field is not None and field not in frame.columns:
            raise HTTPException(422, "找不到所选字段，请重新打开预览。")
    filling = rules.missing and rules.strategy != "drop"
    if filling and rules.field is None:
        raise HTTPException(422, "请指定需要填充的字段。")
    missing = pd.Series(False, index=frame.index)
    if rules.missing:
        for field in ([rules.field] if rules.field is not None else frame.columns):
            missing |= missing_mask(frame[field])
    duplicates = pd.Series(False, index=frame.index)
    if rules.duplicates:
        if rules.key is None:
            duplicates = frame.duplicated(keep=rules.keep)
        else:
            # 先排除将被移除的缺失行，避免同一编号的有效记录一起丢失。空键不合并。
            eligible = ~missing_mask(frame[rules.key])
            if not filling:
                eligible &= ~missing
            duplicates.loc[eligible] = frame.loc[eligible, rules.key].duplicated(keep=rules.keep)
    removed = duplicates if filling else missing | duplicates
    filled = missing & ~removed
    if filled.any():
        column = frame[rules.field]
        value = fill_value(column[~removed & ~missing], rules)
        frame = frame.copy()
        frame[rules.field] = column.mask(filled, value)
    return CleaningResult(frame, missing, duplicates, removed, filled)


def cleaning_preview(frame: pd.DataFrame, rules: CleaningRules, page: int, retained: bool) -> dict:
    result = apply_cleaning(frame, rules)
    removed = result.removed
    positions = (~removed if retained else removed).to_numpy().nonzero()[0]
    start = (page - 1) * 20
    visible = positions[start:start + 20]
    rows = json.loads(result.frame.iloc[visible].to_json(orient="values", date_format="iso", double_precision=15))
    return {
        "missing": int(result.missing.sum()), "duplicates": int(result.duplicates.sum()),
        "removed": int(removed.sum()), "kept": len(frame) - int(removed.sum()),
        "filled": int(result.filled.sum()),
        "rows": [
            {"number": int(i) + 1, "missing": bool(result.missing.iloc[i]),
             "filled": bool(result.filled.iloc[i]), "duplicate": bool(result.duplicates.iloc[i]), "values": values}
            for i, values in zip(visible, rows)
        ],
    }
