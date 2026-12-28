import json
import operator

from fastapi import APIRouter, HTTPException
from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert

from ..auth import AppAction, CurrentUser
from ..database import AlertRule, AlertTrigger, AlertTriggerRead, AnalysisOwner, AnalysisRun, get_session
from ..schemas import AlertEvaluationRequest, AlertEvaluationResponse, AlertItem, AlertRuleCheck, AlertRuleCreate, AlertRuleUpdate


router = APIRouter(prefix="/api/alerts", dependencies=[AppAction])

COMPARATORS = {
    ">": operator.gt,
    ">=": operator.ge,
    "<": operator.lt,
    "<=": operator.le,
    "=": operator.eq,
}


@router.post("/evaluate", response_model=AlertEvaluationResponse)
def evaluate_alert(request: AlertEvaluationRequest) -> AlertEvaluationResponse:
    """Evaluate a threshold against current chart data without persisting an alert."""
    compare = COMPARATORS[request.operator]
    triggered = [item for item in request.items if compare(item.value, request.threshold)]
    return AlertEvaluationResponse(
        triggered=triggered,
        matched=len(triggered),
        total=len(request.items),
    )


def rule_view(rule: AlertRule) -> dict[str, object]:
    return {"id": rule.id, "name": rule.name, "metric_label": rule.metric_label,
            "operator": rule.operator, "threshold": rule.threshold, "active": rule.active,
            "created_at": rule.created_at.isoformat()}


@router.get("/rules")
def list_rules(user: CurrentUser) -> list[dict[str, object]]:
    with get_session() as session:
        rules = session.scalars(select(AlertRule).where(AlertRule.user_id == user.id).order_by(AlertRule.created_at.desc())).all()
        return [rule_view(rule) for rule in rules]


@router.post("/rules", status_code=201)
def create_rule(request: AlertRuleCreate, user: CurrentUser) -> dict[str, object]:
    with get_session() as session:
        rule = AlertRule(user_id=user.id, name=request.name.strip(), metric_label=request.metric_label.strip(),
                         operator=request.operator, threshold=request.threshold)
        session.add(rule)
        session.commit()
        return rule_view(rule)


@router.delete("/rules/{rule_id}", status_code=204)
def delete_rule(rule_id: int, user: CurrentUser) -> None:
    with get_session() as session:
        rule = session.scalar(select(AlertRule).where(AlertRule.id == rule_id, AlertRule.user_id == user.id).with_for_update())
        if rule is None:
            raise HTTPException(status_code=404, detail="找不到指定告警规则")
        trigger_ids = select(AlertTrigger.id).where(AlertTrigger.rule_id == rule_id)
        session.execute(delete(AlertTriggerRead).where(AlertTriggerRead.trigger_id.in_(trigger_ids)))
        session.query(AlertTrigger).filter(AlertTrigger.rule_id == rule_id).delete()
        session.delete(rule)
        session.commit()


@router.patch("/rules/{rule_id}")
def update_rule(rule_id: int, request: AlertRuleUpdate, user: CurrentUser) -> dict[str, object]:
    with get_session() as session:
        rule = session.scalar(select(AlertRule).where(AlertRule.id == rule_id, AlertRule.user_id == user.id))
        if rule is None:
            raise HTTPException(status_code=404, detail="找不到指定告警规则")
        rule.active = request.active
        session.commit()
        return rule_view(rule)


@router.post("/rules/{rule_id}/check", response_model=AlertEvaluationResponse)
def check_rule(rule_id: int, request: AlertRuleCheck, user: CurrentUser) -> AlertEvaluationResponse:
    with get_session() as session:
        rule = session.scalar(select(AlertRule).where(AlertRule.id == rule_id, AlertRule.user_id == user.id).with_for_update())
        if rule is None:
            raise HTTPException(status_code=404, detail="找不到指定告警规则")
        items = request.items
        if request.analysis_id is not None:
            run = session.scalar(select(AnalysisRun).join(AnalysisOwner).where(
                AnalysisRun.id == request.analysis_id,
                AnalysisOwner.user_id == user.id,
            ).with_for_update(of=AnalysisRun))
            if run is None:
                raise HTTPException(status_code=404, detail="找不到指定分析记录")
            chart = json.loads(run.result_json).get("chart", {})
            if chart.get("unit") != rule.metric_label:
                raise HTTPException(status_code=422, detail="当前分析指标与告警规则不匹配")
            items = [AlertItem(label=str(item["label"])[:200], value=item["value"]) for item in chart.get("items", [])[:500]]
        compare = COMPARATORS[rule.operator]
        triggered = [item for item in items if compare(item.value, rule.threshold)]
        if triggered:
            session.add(AlertTrigger(rule_id=rule.id, analysis_id=request.analysis_id,
                                     matched_count=len(triggered), matched_json=json.dumps([item.model_dump() for item in triggered], ensure_ascii=False)))
            session.commit()
        return AlertEvaluationResponse(triggered=triggered, matched=len(triggered), total=len(items))


@router.get("/rules/{rule_id}/triggers")
def list_triggers(rule_id: int, user: CurrentUser) -> list[dict[str, object]]:
    with get_session() as session:
        rule = session.scalar(select(AlertRule).where(AlertRule.id == rule_id, AlertRule.user_id == user.id))
        if rule is None:
            raise HTTPException(status_code=404, detail="找不到指定告警规则")
        triggers = session.scalars(select(AlertTrigger).where(AlertTrigger.rule_id == rule_id).order_by(AlertTrigger.created_at.desc()).limit(20)).all()
        return [{"id": item.id, "matched_count": item.matched_count, "matched": json.loads(item.matched_json), "created_at": item.created_at.isoformat()} for item in triggers]


@router.get("/triggers/recent")
def list_recent_triggers(user: CurrentUser) -> list[dict[str, object]]:
    with get_session() as session:
        rows = session.execute(
            select(AlertTrigger, AlertRule, AlertTriggerRead.trigger_id)
            .join(AlertRule, AlertRule.id == AlertTrigger.rule_id)
            .outerjoin(AlertTriggerRead, AlertTriggerRead.trigger_id == AlertTrigger.id)
            .where(AlertRule.user_id == user.id)
            .order_by(AlertTrigger.created_at.desc(), AlertTrigger.id.desc())
            .limit(20)
        ).all()
        return [{
            "id": trigger.id,
            "rule_id": rule.id,
            "rule_name": rule.name,
            "analysis_id": trigger.analysis_id,
            "read": read_id is not None,
            "matched_count": trigger.matched_count,
            "matched": json.loads(trigger.matched_json),
            "created_at": trigger.created_at.isoformat() + "Z",
        } for trigger, rule, read_id in rows]


@router.get("/triggers/unread-count")
def unread_trigger_count(user: CurrentUser) -> dict[str, int]:
    with get_session() as session:
        count = session.scalar(
            select(func.count(AlertTrigger.id))
            .join(AlertRule, AlertRule.id == AlertTrigger.rule_id)
            .outerjoin(AlertTriggerRead, AlertTriggerRead.trigger_id == AlertTrigger.id)
            .where(AlertRule.user_id == user.id, AlertTriggerRead.trigger_id.is_(None))
        )
        return {"count": count or 0}


@router.delete("/triggers/{trigger_id}", status_code=204)
def delete_trigger(trigger_id: int, user: CurrentUser) -> None:
    with get_session() as session:
        # 与规则删除和检查使用相同的规则行锁，保证关联记录在同一事务内清理。
        trigger = session.scalar(
            select(AlertTrigger)
            .join(AlertRule, AlertRule.id == AlertTrigger.rule_id)
            .where(AlertTrigger.id == trigger_id, AlertRule.user_id == user.id)
            .with_for_update(of=AlertRule)
        )
        if trigger is None:
            raise HTTPException(status_code=404, detail="找不到指定告警记录")
        session.execute(delete(AlertTriggerRead).where(AlertTriggerRead.trigger_id == trigger_id))
        session.delete(trigger)
        session.commit()


def mark_triggers_read(user_id: int, trigger_id: int | None = None) -> None:
    owned = (
        select(AlertTrigger.id)
        .join(AlertRule, AlertRule.id == AlertTrigger.rule_id)
        .where(AlertRule.user_id == user_id)
    )
    with get_session() as session:
        if trigger_id is not None:
            owned = owned.where(AlertTrigger.id == trigger_id)
            if session.scalar(owned) is None:
                raise HTTPException(status_code=404, detail="找不到指定告警记录")
        # A single insert makes repeated and concurrent read requests idempotent.
        session.execute(
            insert(AlertTriggerRead).from_select(["trigger_id"], owned).on_conflict_do_nothing()
        )
        session.commit()


@router.patch("/triggers/read", status_code=204)
def mark_all_triggers_read(user: CurrentUser) -> None:
    mark_triggers_read(user.id)


@router.patch("/triggers/{trigger_id}/read", status_code=204)
def mark_trigger_read(trigger_id: int, user: CurrentUser) -> None:
    mark_triggers_read(user.id, trigger_id)
