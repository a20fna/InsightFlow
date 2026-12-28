import json
import operator

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..database import AlertRule, AlertTrigger, AnalysisOwner, AnalysisRun, get_session


def save_analysis_result(question: str, result: dict[str, object], user_id: int) -> dict[str, object]:
    with get_session() as session:
        analysis_id = store_analysis_result(session, question, result, user_id)
        session.commit()
    return {**result, "analysis_id": analysis_id}


def store_analysis_result(session: Session, question: str, result: dict[str, object], user_id: int) -> int:
    run = AnalysisRun(
        question=question,
        summary=str(result["summary"]),
        result_json=json.dumps(result, ensure_ascii=False),
    )
    session.add(run)
    session.flush()
    session.add(AnalysisOwner(analysis_id=run.id, user_id=user_id))
    chart = result.get("chart", {})
    chart_unit = chart.get("unit") if isinstance(chart, dict) else None
    chart_items = chart.get("items", []) if isinstance(chart, dict) else []
    if chart_unit and isinstance(chart_items, list):
        rules = session.scalars(select(AlertRule).where(
            AlertRule.user_id == user_id,
            AlertRule.active.is_(True),
            AlertRule.metric_label == chart_unit,
        ).order_by(AlertRule.id).with_for_update(read=True, key_share=True)).all()
        comparisons = {
            ">": operator.gt, ">=": operator.ge, "<": operator.lt,
            "<=": operator.le, "=": operator.eq,
        }
        for rule in rules:
            compare = comparisons.get(rule.operator)
            if compare is None:
                continue
            matched = [
                item for item in chart_items[:500]
                if isinstance(item, dict) and isinstance(item.get("value"), (int, float))
                and compare(item["value"], rule.threshold)
            ]
            if matched:
                session.add(AlertTrigger(
                    rule_id=rule.id,
                    analysis_id=run.id,
                    matched_count=len(matched),
                    matched_json=json.dumps(matched, ensure_ascii=False),
                ))
    return run.id
