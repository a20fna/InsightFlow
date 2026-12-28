from collections import Counter
import math
import operator
import re

import pandas as pd
from pandas.api.types import is_bool_dtype, is_numeric_dtype, is_string_dtype


FIELD_ALIASES = {
    "品类": "category", "商品品类": "category", "渠道": "channel",
    "客户分群": "customer_segment", "订单日期": "order_date",
    "订单编号": "order_id", "销量": "quantity", "数量": "quantity",
    "销售额": "revenue", "营收": "revenue",
}
AGGREGATIONS = {
    "合计": "sum", "总和": "sum", "总计": "sum", "求和": "sum",
    "平均": "mean", "平均值": "mean", "均值": "mean",
    "中位数": "median", "中位": "median", "标准差": "std", "波动": "std",
    "环比变化": "mom", "环比": "mom", "同比变化": "yoy", "同比": "yoy",
    "最大值": "max", "最小值": "min",
    "P90": "p90", "P95": "p95", "P99": "p99",
}
PERCENTILES = {"p90": 0.90, "p95": 0.95, "p99": 0.99}
QUOTED_FIELD = r"`(?:[^`]|``)+`"
FIELD_TOKEN = rf"{QUOTED_FIELD}|.+?"
DISTINCT_METRIC = rf"(?:({FIELD_TOKEN})\s*(?:去重计数|去重数量|去重数|唯一值数)|(?:不同|去重|唯一)\s*({FIELD_TOKEN})\s*(?:个数|数量|人数|数))"
TIME_GROUPS = {
    "每天": ("D", "日期"),
    "每周": ("W-SUN", "周起始日"),
    "每月": ("M", "月份"),
    "每季度": ("Q", "季度"),
}
TIME_INTERVAL = "|".join(TIME_GROUPS)
DATE_LITERAL = r"[0-9]{4}-[0-9]{2}-[0-9]{2}"
OPERATORS = {
    "=": operator.eq, "为": operator.eq, "等于": operator.eq, "是": operator.eq, "包含": operator.eq,
    "不等于": operator.ne, "不是": operator.ne, "不包含": operator.ne,
    ">=": operator.ge, "大于等于": operator.ge, "不低于": operator.ge,
    "<=": operator.le, "小于等于": operator.le, "不高于": operator.le,
    ">": operator.gt, "大于": operator.gt, "<": operator.lt, "小于": operator.lt,
}
FILTER_OPERATOR = "|".join(re.escape(key) for key in sorted(OPERATORS, key=len, reverse=True))
NUMBER = r"[+-]?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)"
MAX_QUESTION_LENGTH = 500


class AnalysisError(ValueError):
    pass


def resolve_field(token: str, frame: pd.DataFrame) -> str:
    name = token.strip()
    if re.fullmatch(QUOTED_FIELD, name):
        name = name[1:-1].replace("``", "`")
    for candidate in (name, FIELD_ALIASES.get(name, name)):
        matches = [column for column in frame.columns if str(column).casefold() == candidate.casefold()]
        if len(matches) == 1:
            return matches[0]
        if matches:
            raise AnalysisError(f"字段“{name}”有多个匹配，请调整数据集字段名。")
    raise AnalysisError(f"找不到字段“{name}”，请使用所选数据集的字段名。")


def is_metric_column(column: pd.Series) -> bool:
    return is_numeric_dtype(column) and not is_bool_dtype(column)


def is_identifier_field(field: str) -> bool:
    return bool(re.search(r"(?:编号|编码|序号|(?:^|[_ ])id)$", str(field), re.IGNORECASE))


def parse_metric(text: str, frame: pd.DataFrame) -> tuple[str | None, str, str]:
    count_term = re.sub(r"[\s，,；;。？?]", "", text).casefold()
    distinct = re.fullmatch(DISTINCT_METRIC, text)
    if distinct:
        token = (distinct[1] or distinct[2]).strip()
        if distinct[2] and token in {"客户", "用户", "订单", "工单", "商品", "产品"} and token not in frame.columns:
            candidates = [field for field in frame.columns if token in str(field) and is_identifier_field(field)]
            if len(candidates) != 1:
                raise AnalysisError(f"请指定要统计的{token}标识字段，例如“统计 客户编号 去重数”。")
            token = candidates[0]
        field = resolve_field(token, frame)
        return field, "nunique", f"{field} 去重计数"

    share = re.fullmatch(r"(.+?)(?:的)?(占比|比例|贡献率)", text.strip())
    if share:
        field, base_operation, _ = parse_metric(share[1], frame)
        if base_operation == "nunique" or base_operation in PERCENTILES:
            raise AnalysisError("占比按数值字段合计计算。请分别查询去重数或百分位。")
        if field is None:
            raise AnalysisError("占比分析需要指定数值字段，例如“按品类统计销售额占比”。")
        if not is_metric_column(frame[field]):
            raise AnalysisError(f"字段“{field}”需要是数值字段才能计算占比。")
        return field, "share", f"{field}占比"

    count_phrase = re.fullmatch(r"(.+?)(有多少|是多少|有几条|有几行|多少行|多少条|多少个)", count_term)
    if count_phrase:
        try:
            field = resolve_field(count_phrase[1], frame)
            if is_metric_column(frame[field]):
                operation = "count" if is_identifier_field(field) or count_phrase[2] in {"有几条", "有几行", "多少行", "多少条", "多少个"} else "sum"
                label = f"{field} 计数" if operation == "count" else f"{field} 合计"
                return field, operation, label
            return None, "size", "记录数"
        except AnalysisError:
            if count_phrase[2] in {"有多少", "是多少"}:
                return parse_metric(count_phrase[1], frame)
    if count_term in {"记录数", "行数", "订单数", "订单数量", "数据量", "数量", "多少行", "多少条", "有多少", "有几条", "多少个"}:
        label = "订单数（按行计）" if "订单" in count_term else "记录数"
        return None, "size", label

    quoted_metric = re.fullmatch(rf"({QUOTED_FIELD})\s*(\S+)", text)
    if quoted_metric and quoted_metric[2].upper() in AGGREGATIONS:
        field = resolve_field(quoted_metric[1], frame)
        label = quoted_metric[2].upper()
    else:
        # Prefer a real column name when it happens to contain an aggregation keyword.
        try:
            field = resolve_field(text, frame)
            if is_identifier_field(field):
                return field, "count", f"{field} 计数"
            label = "合计"
        except AnalysisError:
            for label in sorted((*AGGREGATIONS, "总", "全部"), key=len, reverse=True):
                if text.upper().startswith(label):
                    field = resolve_field(text[len(label):], frame)
                    break
                suffix = "总额" if label == "总" else label
                if text.upper().endswith(suffix):
                    field = resolve_field(text[:-len(suffix)], frame)
                    break
            else:
                raise AnalysisError(f"无法识别指标“{text}”。请使用字段名加合计、平均值、P95 或去重数，也可统计记录数。") from None

    if label not in AGGREGATIONS:
        label = "合计"
    if not is_metric_column(frame[field]):
        raise AnalysisError(f"字段“{field}”需要是数值字段才能计算{label}。")
    return field, AGGREGATIONS[label], f"{field} {label}"


def suggest_questions(frame: pd.DataFrame) -> list[str]:
    name_counts = Counter(str(field).casefold() for field in frame.columns)
    group = None
    metrics = []
    date_fields = []
    for field, column in frame.items():
        name = str(field)
        if name_counts[name.casefold()] != 1 or not name.strip():
            continue
        token = "`" + name.replace("`", "``") + "`"
        if is_metric_column(column):
            if len(f"统计 {token} 平均值") <= MAX_QUESTION_LENGTH and column.replace([math.inf, -math.inf], math.nan).notna().any():
                metrics.append((field, token))
            continue
        if not is_bool_dtype(column) and len(f"按 {token} 每周统计记录数") <= MAX_QUESTION_LENGTH:
            # Calendar buckets need a date, while values such as 09:30 are valid category labels.
            text = column.astype("string").str.strip()
            has_year = text.str.contains(r"(?<![0-9])[0-9]{4}(?![0-9])", na=False)
            date_like = has_year & text.str.len().gt(4).fillna(False)
            if date_like.any():
                date_rows = pd.to_datetime(column.where(date_like), format="mixed", errors="coerce", utc=True).notna()
                if int(date_rows.sum()) * 2 >= column.count():
                    date_fields.append((name, token, date_rows))
                    continue
        if group is None and (is_string_dtype(column.dtype) or is_bool_dtype(column.dtype)):
            if len(f"按 {token} 统计记录数") <= MAX_QUESTION_LENGTH and 1 < column.nunique() <= 20:
                group = (column.notna(), token)

    # Prefer business measures when the dataset also contains numeric IDs.
    metrics.sort(key=lambda metric: bool(re.search(r"(?:^|[_ ])id$|编号$", str(metric[0]), re.IGNORECASE)))
    date_fields.sort(key=lambda date: not bool(re.search(r"日期|时间|date|time", str(date[0]), re.IGNORECASE)))
    questions = []
    if group is not None:
        group_rows, group_token = group
        for field, token in metrics:
            question = f"按 {group_token} 统计 {token} 合计"
            if len(question) <= MAX_QUESTION_LENGTH and frame.loc[group_rows, field].replace([math.inf, -math.inf], math.nan).notna().any():
                questions.append(question)
                break
        questions.append(f"按 {group_token} 统计记录数")
    if date_fields:
        _, date_token, date_rows = date_fields[0]
        trend_question = f"按 {date_token} 每周统计记录数"
        for field, metric_token in metrics:
            question = f"按 {date_token} 每周统计 {metric_token} 合计"
            if len(question) <= MAX_QUESTION_LENGTH and frame.loc[date_rows, field].replace([math.inf, -math.inf], math.nan).notna().any():
                trend_question = question
                break
        questions.append(trend_question)
    if metrics:
        questions.append(f"统计 {metrics[0][1]} 平均值")
    questions.append("统计记录数")
    return questions[:3]


def date_bounds(value: str) -> tuple[pd.Timestamp, pd.Timestamp]:
    try:
        year = re.fullmatch(r"([0-9]{4})(?:\s*年)?", value)
        if year:
            start = pd.Timestamp(year=int(year[1]), month=1, day=1, tz="UTC")
            return start, start + pd.DateOffset(years=1)
        quarter = re.fullmatch(r"([0-9]{4})(?:年\s*第?\s*([1-4])季度|\s*[- ]?\s*[Qq]([1-4]))", value)
        if quarter:
            month = 3 * (int(quarter[2] or quarter[3]) - 1) + 1
            start = pd.Timestamp(year=int(quarter[1]), month=month, day=1, tz="UTC")
            return start, start + pd.DateOffset(months=3)
        if re.fullmatch(DATE_LITERAL, value):
            start = pd.Timestamp(value, tz="UTC")
            return start, start + pd.Timedelta(days=1)
        month = re.fullmatch(r"([0-9]{4})[-年]([0-9]{1,2})月?", value)
        if month:
            start = pd.Timestamp(year=int(month[1]), month=int(month[2]), day=1, tz="UTC")
            return start, start + pd.offsets.MonthBegin()
        span = re.fullmatch(rf"({DATE_LITERAL})\s*(?:至|到)\s*({DATE_LITERAL})", value)
        if span:
            start, end = (pd.Timestamp(day, tz="UTC") for day in span.groups())
            if start <= end:
                return start, end + pd.Timedelta(days=1)
    except (ValueError, OverflowError):
        pass
    raise AnalysisError("日期筛选支持自然年、季度、月份、单日和日期范围，例如 2026 年、2026年第4季度或 2026-11。")


def read_dates(column: pd.Series) -> pd.Series:
    if is_numeric_dtype(column) or is_bool_dtype(column):
        raise AnalysisError(f"字段“{column.name}”需要是日期字段。")
    dates = pd.to_datetime(column, format="mixed", errors="coerce", utc=True)
    if column.notna().any() and not dates.notna().any():
        raise AnalysisError(f"字段“{column.name}”没有可识别的日期。")
    return dates


def missing_mask(column: pd.Series) -> pd.Series:
    """质量报告与分析筛选使用相同的缺失定义。"""
    if is_metric_column(column):
        return column.isna() | column.isin([math.inf, -math.inf])
    return column.isna() | column.astype("string").str.strip().eq("").fillna(False)


def filter_mask(frame: pd.DataFrame, clause: str) -> tuple[pd.Series, str, str]:
    clause = re.sub(r"^(?:仅看|只看|其中|筛选)\s*", "", clause).strip()
    null_check = re.fullmatch(rf"({FIELD_TOKEN})\s*(不为空|非空|为空|缺失)", clause)
    if null_check:
        field = resolve_field(null_check[1], frame)
        missing = missing_mask(frame[field])
        present = null_check[2] in {"不为空", "非空"}
        return (~missing if present else missing), field, f"{field} {null_check[2]}"
    relative_date = re.fullmatch(rf"({FIELD_TOKEN})\s*(早于|晚于|之前|之后)\s*({DATE_LITERAL})", clause)
    if relative_date:
        field = resolve_field(relative_date[1], frame)
        boundary, following_day = date_bounds(relative_date[3])
        dates = read_dates(frame[field])
        if relative_date[2] in {"早于", "之前"}:
            mask = dates < boundary
        else:
            mask = dates >= following_day
        return mask.fillna(False), field, f"{field} {relative_date[2]} {relative_date[3]}（UTC）"

    date = re.fullmatch(rf"({FIELD_TOKEN})\s*(?:在|从)\s*([0-9][0-9][0-9][0-9].*)", clause)
    if date:
        field = resolve_field(date[1], frame)
        start, end = date_bounds(date[2])
        dates = read_dates(frame[field])
        mask = (dates >= start) & (dates < end)
        end_date = (end - pd.Timedelta(days=1)).date()
        date_range = str(start.date()) if start.date() == end_date else f"{start.date()} 至 {end_date}"
        return mask, field, f"{field} 在 {date_range}（UTC）"

    between = re.fullmatch(rf"({FIELD_TOKEN})\s*(?:介于|在|从)\s*({NUMBER})\s*(?:至|到|和)\s*({NUMBER})\s*(?:之间)?", clause)
    if between:
        field = resolve_field(between[1], frame)
        if not is_metric_column(frame[field]):
            raise AnalysisError(f"字段“{field}”需要是数值字段才能使用范围筛选。")
        lower, upper = float(between[2]), float(between[3])
        if lower > upper:
            lower, upper = upper, lower
        mask = frame[field].between(lower, upper, inclusive="both")
        return mask.fillna(False), field, f"{field} 在 {lower:g} 至 {upper:g} 之间（含边界）"

    comparison = re.fullmatch(rf"({FIELD_TOKEN})\s*({FILTER_OPERATOR})\s*(.+)", clause)
    if not comparison or not comparison[3].strip():
        raise AnalysisError(f"无法识别筛选条件“{clause}”。可使用“渠道为官网”“销量大于等于2”或“订单日期在2026-11”。")
    field = resolve_field(comparison[1], frame)
    symbol, value = comparison[2], comparison[3].strip()
    if value[0] in "><=≥≤!":
        raise AnalysisError(f"无法识别筛选条件“{clause}”中的比较符号。")
    column = frame[field]
    compare = OPERATORS[symbol]
    if pd.api.types.is_numeric_dtype(column) and not pd.api.types.is_bool_dtype(column):
        number = pd.to_numeric(value, errors="coerce") if re.fullmatch(NUMBER, value) else math.nan
        if not math.isfinite(number):
            raise AnalysisError(f"字段“{field}”需要与有效数值比较。")
        mask = compare(column, number)
    elif compare in {operator.eq, operator.ne}:
        if symbol in {"包含", "不包含"}:
            mask = column.astype("string").str.contains(value, case=False, regex=False, na=False)
            if symbol == "不包含":
                mask = ~mask
        elif compare is operator.ne:
            mask = column.astype("string").str.casefold() != value.casefold()
        else:
            mask = column.astype("string").str.casefold() == value.casefold()
    else:
        raise AnalysisError(f"文本字段“{field}”支持等值筛选。")
    return mask.fillna(False), field, f"{field} {symbol} {value}"


def quoted_field(field: str) -> str:
    return "`" + str(field).replace("`", "``") + "`"


def extract_natural_filters(statement: str, frame: pd.DataFrame) -> tuple[str, list[str]]:
    """Extract clear date and exact categorical-value filters from compact Chinese phrasing."""
    remaining = statement
    filters = []
    changed = False
    date_match = re.search(rf"({DATE_LITERAL})(之前|以前|早于|之后|以后|晚于)", remaining)
    if date_match:
        date_fields = [
            str(field) for field in frame.columns
            if re.search(r"日期|时间|date|time", str(field), re.IGNORECASE)
        ]
        if not date_fields:
            for field, column in frame.items():
                if is_numeric_dtype(column) or is_bool_dtype(column) or column.dropna().empty:
                    continue
                parsed = pd.to_datetime(column, format="mixed", errors="coerce", utc=True)
                if int(parsed.notna().sum()) * 2 >= int(column.notna().sum()):
                    date_fields.append(str(field))
        if len(date_fields) == 1:
            relation = "之前" if date_match[2] in {"之前", "以前", "早于"} else "之后"
            filters.append(f"{quoted_field(date_fields[0])}{relation}{date_match[1]}")
            remaining = remaining[:date_match.start()] + remaining[date_match.end():]
            changed = True

    # Match only an exact value present in the selected dataset, avoiding invented filters.
    category_matches: list[tuple[str, str]] = []
    for field, column in frame.items():
        if is_numeric_dtype(column) or is_bool_dtype(column):
            continue
        values = column.dropna().astype(str).unique()
        for value in values:
            candidate = value.strip()
            if len(candidate) < 2 or re.match(r"^[0-9]{4}[-/][0-9]{1,2}[-/][0-9]{1,2}(?:$|[ T])", candidate):
                continue
            value_start = remaining.casefold().find(candidate.casefold())
            if value_start < 0:
                continue
            preceding_text = remaining[:value_start].rstrip()
            if re.search(r"(?:为|是|等于|包含|不等于|不包含|早于|晚于|之前|之后|在|从)$", preceding_text):
                continue
            category_matches.append((str(field), candidate))
    if category_matches:
        longest_length = max(len(value) for _, value in category_matches)
        longest_matches = list(dict.fromkeys(
            match for match in category_matches if len(match[1]) == longest_length
        ))
        if len(longest_matches) == 1:
            field, value = longest_matches[0]
            value_start = remaining.casefold().find(value.casefold())
            remaining = remaining[:value_start] + remaining[value_start + len(value):]
            filters.append(f"{quoted_field(field)}为{value}")
            changed = True

    per_user = bool(re.search(r"(?:不同(?:用户|客户)(?!\s*(?:人数|数量|个数|数|编号|编码))|各(?:用户|客户)|各自)", statement))
    if per_user:
        user_fields = [
            str(field) for field in frame.columns
            if is_identifier_field(str(field))
            and re.search(r"用户|客户|user|customer", str(field), re.IGNORECASE)
        ]
        if len(user_fields) == 1:
            remaining = re.sub(r"(?:不同|各)(?:用户|客户)(?:的)?|(?:用户|客户)?各自(?:的)?", "", remaining)
            remaining = re.sub(r"的", "", remaining)
            remaining = re.sub(r"[，,；;、]", "", remaining).strip()
            remaining = f"按 {quoted_field(user_fields[0])} 统计 {remaining}".strip()
            changed = True

    if not changed:
        return statement, []
    if per_user:
        remaining = re.sub(r"(?:不同|各)(?:用户|客户)(?:的)?|(?:用户|客户)?各自(?:的)?", "", remaining)
    remaining = re.sub(r"的", "", remaining)
    remaining = re.sub(r"^[，,；;、\s]+|[，,；;、\s]+$", "", remaining)
    remaining = re.sub(r"\s+", " ", remaining).strip()
    return remaining, filters


def format_result(value: float | int, operation: str) -> str:
    if not math.isfinite(value):
        return "—"
    if operation in {"share", "mom", "yoy"}:
        return f"{value:,.2f}%"
    return f"{int(value):,}" if operation in {"size", "count", "nunique"} else f"{value:,.2f}"


def build_insights(items: list[dict[str, object]], *, time_group: bool, label: str, operation: str) -> list[str]:
    """Generate short, deterministic observations that can be reused by the UI and reports."""
    if not items:
        return []
    values = [float(item["value"]) for item in items]
    highest = max(items, key=lambda item: float(item["value"]))
    lowest = min(items, key=lambda item: float(item["value"]))
    insights = [
        f"最高分组为“{highest['label']}”，{label} {format_result(float(highest['value']), operation)}。",
        f"最低分组为“{lowest['label']}”，{label} {format_result(float(lowest['value']), operation)}。",
    ]
    if time_group and len(items) >= 2:
        first, latest = values[0], values[-1]
        if first == 0:
            insights.append(f"首个周期为 0，无法计算相对变化，末期为 {format_result(latest, operation)}。")
        else:
            change = (latest - first) / abs(first) * 100
            direction = "上升" if change > 0 else "下降" if change < 0 else "持平"
            insights.append(f"从首个周期到末个周期{direction} {abs(change):.1f}%。")
    return insights


def analyze_frame(frame: pd.DataFrame, question: str, dataset_id: str) -> dict[str, object]:
    # Keep separators inside quoted field names. Only separators between clauses start filters.
    text = question.strip().rstrip("。？?")
    # 显式引用的字段可能包含分类值，避免将字段名误拆成筛选条件。
    explicit = re.match(rf"^(?:统计\s*(?:记录数[，,；;]\s*)?|按\s*){QUOTED_FIELD}", text)
    text, extracted_filters = (text, []) if explicit else extract_natural_filters(text, frame)
    clauses = []
    start = 0
    for token in re.finditer(rf"{QUOTED_FIELD}|[，,；;]", text):
        if token.group().startswith("`"):
            continue
        clauses.append(text[start:token.start()].strip())
        start = token.end()
    clauses.append(text[start:].strip())
    statement = clauses[0]
    clauses = [statement, *extracted_filters, *clauses[1:]]
    embedded_filter = None
    rank_limit = None
    rank_direction = None
    # Accept natural phrasing such as “客户编号为 CUST-004 的销量占比”.
    natural_share = re.fullmatch(r"(.+?)的\s*(.+(?:占比|比例|贡献率))", statement)
    if natural_share:
        try:
            embedded_filter = filter_mask(frame, natural_share[1])
            parse_metric(natural_share[2], frame)
            statement = natural_share[2].strip()
            clauses[0] = statement
        except AnalysisError:
            embedded_filter = None
    rank_match = re.search(r"(?:取|看)?(前|后)\s*(\d+)\s*(?:名|个|条)?$", statement)
    if rank_match:
        rank_limit = int(rank_match[2])
        if rank_limit < 1 or rank_limit > 100:
            raise AnalysisError("排名数量需要在 1 到 100 之间。")
        rank_direction = rank_match[1]
        statement = statement[:rank_match.start()].rstrip()
        clauses[0] = statement
    time_group = re.fullmatch(rf"按\s*({QUOTED_FIELD}|[^`]+?\s)\s*({TIME_INTERVAL})\s*(?:统计|计算|汇总|查看)\s*(.+)", statement, re.DOTALL)
    group = re.fullmatch(rf"(?:按|根据)\s*({FIELD_TOKEN})\s*(?:统计|计算|汇总|查看)\s*(.+)", statement, re.DOTALL)
    if not group:
        group = re.fullmatch(rf"各\s*({FIELD_TOKEN})\s*的\s*(.+?)\s*是多少", statement, re.DOTALL)
    if not group:
        group = re.fullmatch(rf"(?:统计|计算|汇总|查看)\s*各\s*({FIELD_TOKEN})\s*的\s*(.+)", statement, re.DOTALL)
    if group and not time_group:
        # Accept compact Chinese phrasing while preserving literal field names such as “活动每周”.
        group_name = group[1].strip().casefold()
        if not any(str(field).casefold() == group_name for field in frame.columns):
            time_group = re.fullmatch(rf"按\s*([^`]+?)({TIME_INTERVAL})\s*(?:统计|计算|汇总|查看)\s*(.+)", statement, re.DOTALL)
    if not group and re.search(r"(?:按|根据).*(?:分组|分类)", statement):
        raise AnalysisError("分组问题请使用“按字段分组统计指标”，例如“按客户分群分组统计销售额合计”。")
    if statement.startswith(("按", "根据")) and not (time_group or group):
        raise AnalysisError("请在分组字段后加上统计或计算，例如“按品类统计销售额合计”。")
    if time_group:
        group_field = resolve_field(time_group[1], frame)
        metric = time_group[3]
    else:
        group_field = None
        if group:
            group_token = group[1].strip()
            if not re.fullmatch(QUOTED_FIELD, group_token):
                candidate = re.sub(r"\s*(?:分组|分类)$", "", group_token).strip()
                if candidate != group_token and any(str(field).casefold() == candidate.casefold() for field in frame.columns):
                    group_token = candidate
            group_field = resolve_field(group_token, frame)
        metric = group[2] if group else re.sub(r"^(?:统计|计算|汇总|查看)\s*", "", statement)
    if group and not time_group:
        metric = re.sub(r"^(?:分组并计算|分组计算|分组统计|分组|并计算|计算|统计)\s*", "", metric)
        metric = re.sub(r"^(?:总共|总体|整体)\s*", "", metric)
    value_field, operation, label = parse_metric(metric.strip(), frame)
    if operation in {"mom", "yoy"} and not time_group:
        comparison = "环比" if operation == "mom" else "同比"
        raise AnalysisError(f"{comparison}分析需要使用时间分组，例如“按订单日期每月统计销售额{comparison}”。")

    filters = []
    fields = [field for field in (group_field, value_field) if field is not None]
    mask = pd.Series(True, index=frame.index)
    for clause in clauses[1:]:
        # Resolve against the original data so an earlier empty filter cannot hide an invalid date field.
        alternatives = []
        start = 0
        for token in re.finditer(rf"{QUOTED_FIELD}|\s*或\s*", clause):
            if token.group().startswith("`"):
                continue
            alternatives.append(clause[start:token.start()].strip())
            start = token.end()
        if alternatives:
            alternatives.append(clause[start:].strip())
            matches = pd.Series(False, index=frame.index)
            descriptions = []
            fields_in_alternatives = []
            for alternative in alternatives:
                alternative_mask, alternative_field, description = filter_mask(frame, alternative)
                matches |= alternative_mask
                fields_in_alternatives.append(alternative_field)
                descriptions.append(description)
            field = "、".join(dict.fromkeys(fields_in_alternatives))
            description = " 或 ".join(descriptions)
        else:
            matches, field, description = filter_mask(frame, clause)
        mask &= matches
        fields.append(field)
        filters.append(description)
    denominator_mask = mask.copy()
    if embedded_filter is not None:
        embedded_matches, embedded_field, embedded_description = embedded_filter
        mask &= embedded_matches
        fields.append(embedded_field)
        filters.append(embedded_description)
    selected = frame.loc[mask]

    # Use the same rows for the overall metric and the comparison between groups.
    group_key = None
    if time_group:
        frequency, label_heading = TIME_GROUPS[time_group[2]]
        # Convert to UTC before bucketing. W-SUN periods start on Monday.
        dates = read_dates(frame[group_field]).loc[mask].dt.tz_localize(None)
        group_key = dates.dt.to_period(frequency)
    elif group_field is not None:
        group_key = selected[group_field]
    valid_rows = group_key.notna() if group_key is not None else pd.Series(True, index=selected.index)
    if value_field is not None:
        values = selected[value_field]
        if is_metric_column(values):
            values = values.replace([math.inf, -math.inf], math.nan)
        valid_rows &= values.notna()
    usable = selected.loc[valid_rows]
    aggregate_operation = "sum" if operation in {"share", "mom", "yoy"} else operation
    if operation == "size":
        total = len(usable)
    elif operation == "count":
        total = int(usable[value_field].count())
    elif operation == "nunique":
        total = int(usable[value_field].nunique())
    elif usable.empty:
        total = math.nan
    elif operation in {"mom", "yoy"}:
        total = math.nan
    elif operation in PERCENTILES:
        total = usable[value_field].quantile(PERCENTILES[operation])
    else:
        total = usable[value_field].agg(aggregate_operation)
    numerator_total = (float(total) if math.isfinite(float(total)) else 0.0) if operation == "share" else None
    denominator = float(total) if operation == "share" else None
    if operation == "share" and embedded_filter is not None and value_field is not None:
        denominator_values = frame.loc[denominator_mask, value_field].replace([math.inf, -math.inf], math.nan).dropna()
        denominator = float(denominator_values.sum()) if not denominator_values.empty else 0.0
        if denominator == 0:
            raise AnalysisError("占比的基准数据合计为 0，无法计算占比。请调整筛选条件或指标字段。")
    if denominator is not None:
        if not math.isfinite(denominator) or denominator == 0:
            raise AnalysisError("所选数据的数值合计为 0，无法计算占比。请调整筛选条件或指标字段。")
        total = numerator_total / denominator * 100 if embedded_filter is not None else 100.0

    items = []
    if group_key is not None and not usable.empty:
        grouped = usable.groupby(group_key.loc[valid_rows], observed=True, sort=False)
        if operation == "size":
            results = grouped.size()
        elif operation in PERCENTILES:
            results = grouped[value_field].quantile(PERCENTILES[operation])
        else:
            results = grouped[value_field].agg(aggregate_operation)
        if time_group:
            results = results.sort_index()
        if operation == "mom":
            changes = results.pct_change(fill_method=None) * 100
            results = changes.iloc[1:]
        elif operation == "yoy":
            prior_period_changes = {}
            for period, current_value in results.items():
                prior_period = (period.start_time - pd.DateOffset(years=1)).to_period(frequency)
                previous_value = results.get(prior_period)
                if previous_value is not None and previous_value != 0:
                    prior_period_changes[period] = (current_value - previous_value) / abs(previous_value) * 100
            results = pd.Series(prior_period_changes, dtype=float)
        if operation in {"mom", "yoy"}:
            results = results[results.map(lambda value: math.isfinite(float(value)))]
            if not results.empty:
                total = float(results.iloc[-1])
        if denominator is not None:
            results = results / denominator * 100
        if not time_group:
            results = results.sort_values(ascending=False, kind="stable")
        items = [{"label": (
                      str(key).split("/", 1)[0] if time_group and frequency == "W-SUN"
                      else f"{key.year}年第{key.quarter}季度" if time_group and frequency == "Q"
                      else str(key)
                  ),
                  "value": round(float(value), 2)} for key, value in results.items() if math.isfinite(value)]
    elif group_key is None and math.isfinite(total):
        items = [{"label": label, "value": round(float(total), 2)}]

    method = f"按 {group_field} 分组并计算 {label}" if group_field is not None else f"计算 {label}"
    chart = {"unit": f"{label}（%）" if operation in {"share", "mom", "yoy"} else label}
    if time_group:
        calendar = "UTC，周一开始" if frequency == "W-SUN" else "UTC"
        method = f"按 {group_field} {time_group[2]}分组（{calendar}），计算 {label}"
        chart["label_heading"] = label_heading
    if operation == "nunique":
        method += "，仅计非空唯一值"
    elif operation in PERCENTILES:
        method += "，采用线性插值"
    elif operation == "mom":
        method += "，按时间顺序与上一有数据周期比较"
    if rank_limit is not None:
        if group_key is None:
            raise AnalysisError("排名问题需要先指定分组字段，例如“按品类统计销售额合计前3名”。")
        items = sorted(items, key=lambda item: float(item["value"]), reverse=rank_direction == "前")[:rank_limit]
        method += f"，取{rank_direction}{rank_limit}名"
    chart["title"] = method
    chart["items"] = items
    insights = build_insights(items, time_group=bool(time_group) and rank_limit is None, label=label, operation=operation)
    excluded = len(selected) - len(usable)
    exclusion_reason = "日期缺失或无法识别，或指标无效" if time_group else "分组缺失或指标无效"
    summary = f"共扫描 {len(frame):,} 行，筛选后 {len(selected):,} 行，参与计算 {len(usable):,} 行。"
    if math.isfinite(total):
        summary += f"{label}为 {format_result(total, operation)}。"
    else:
        summary += "没有可展示的数值结果。"
    return {
        "question": question,
        "summary": summary,
        "metrics": [
            {"label": label, "value": format_result(total, operation)},
            {"label": "参与计算", "value": f"{len(usable):,} 行"},
        ],
        "chart": chart,
        "insights": insights,
        "evidence": {
            "dataset": dataset_id, "rows_scanned": len(frame), "rows_matched": len(selected),
            "fields": list(dict.fromkeys(str(field) for field in fields)), "method": method, "filters": filters,
        },
        "steps": [
            "读取所选数据集",
            f"应用 {len(filters)} 个筛选条件，保留 {len(selected):,} 行" if filters else "使用全量数据",
            f"排除 {excluded:,} 行（{exclusion_reason}），{method}" if excluded else method,
        ],
    }
