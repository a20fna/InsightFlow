from datetime import datetime
import json
import math

from fastapi import APIRouter, HTTPException
from sqlalchemy import func, select

from ..auth import AppAction, CurrentUser
from ..database import AnalysisOwner, AnalysisRun, Dashboard, DashboardAnalysis, get_session
from ..schemas import DashboardAnalysisCreate, DashboardAnalysisMove, DashboardCreate, DashboardRename


router = APIRouter(prefix="/api/dashboards", dependencies=[AppAction])


def lock_dashboard(session, dashboard_id: int, user_id: int) -> Dashboard:
    dashboard = session.scalar(select(Dashboard).where(
        Dashboard.id == dashboard_id,
        Dashboard.user_id == user_id,
    ).with_for_update())
    if dashboard is None:
        raise HTTPException(status_code=404, detail="找不到指定仪表盘")
    return dashboard


def owned_analysis(session, analysis_id: int, user_id: int) -> AnalysisRun:
    analysis = session.scalar(select(AnalysisRun).join(AnalysisOwner).where(
        AnalysisRun.id == analysis_id,
        AnalysisOwner.user_id == user_id,
    ))
    if analysis is None:
        raise HTTPException(status_code=404, detail="找不到指定分析记录")
    return analysis


def dashboard_item_view(link: DashboardAnalysis, analysis: AnalysisRun) -> dict[str, object]:
    try:
        result = json.loads(analysis.result_json)
    except (TypeError, json.JSONDecodeError):
        result = {}
    if not isinstance(result, dict):
        result = {}

    metrics = result.get("metrics", [])
    if not isinstance(metrics, list):
        metrics = []
    metric_preview = [
        {"label": str(metric["label"])[:80], "value": str(metric["value"])[:100]}
        for metric in metrics[:3]
        if isinstance(metric, dict) and "label" in metric and "value" in metric
    ]

    chart = result.get("chart", {})
    if not isinstance(chart, dict):
        chart = {}
    chart_items = chart.get("items", [])
    if not isinstance(chart_items, list):
        chart_items = []
    chart_preview = [
        {"label": str(item["label"])[:100], "value": float(item["value"])}
        for item in chart_items[:5]
        if isinstance(item, dict)
        and isinstance(item.get("value"), (int, float))
        and not isinstance(item.get("value"), bool)
        and math.isfinite(item["value"])
        and "label" in item
    ]
    answer = result.get("ai_answer")

    return {
        "id": analysis.id,
        "question": analysis.question,
        "summary": analysis.summary,
        "created_at": analysis.created_at.isoformat(),
        "position": link.position,
        "metrics": metric_preview,
        "chart_title": str(chart.get("title", ""))[:160],
        "chart_unit": str(chart.get("unit", ""))[:100],
        "chart_items": chart_preview,
        "chart_total": len(chart_items),
        "answer_preview": str(answer)[:320] if isinstance(answer, str) else None,
    }


def dashboard_view(session, dashboard: Dashboard, user_id: int) -> dict[str, object]:
    records = session.execute(
        select(DashboardAnalysis, AnalysisRun)
        .join(AnalysisRun, AnalysisRun.id == DashboardAnalysis.analysis_id)
        .join(AnalysisOwner, AnalysisOwner.analysis_id == AnalysisRun.id)
        .where(DashboardAnalysis.dashboard_id == dashboard.id, AnalysisOwner.user_id == user_id)
        .order_by(DashboardAnalysis.position, AnalysisRun.id)
    ).all()
    items = [dashboard_item_view(link, analysis) for link, analysis in records]
    return {
        "id": dashboard.id,
        "name": dashboard.name,
        "item_count": len(items),
        "items": items,
        "created_at": dashboard.created_at.isoformat(),
        "updated_at": dashboard.updated_at.isoformat(),
    }


@router.get("")
def list_dashboards(user: CurrentUser) -> list[dict[str, object]]:
    with get_session() as session:
        dashboards = session.scalars(select(Dashboard).where(
            Dashboard.user_id == user.id,
        ).order_by(Dashboard.updated_at.desc(), Dashboard.id.desc())).all()
        return [dashboard_view(session, dashboard, user.id) for dashboard in dashboards]


@router.post("", status_code=201)
def create_dashboard(request: DashboardCreate, user: CurrentUser) -> dict[str, object]:
    name = request.name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="仪表盘名称不能为空")
    with get_session() as session:
        owned_analysis(session, request.analysis_id, user.id)
        dashboard = Dashboard(user_id=user.id, name=name)
        session.add(dashboard)
        session.flush()
        session.add(DashboardAnalysis(dashboard_id=dashboard.id, analysis_id=request.analysis_id, position=0))
        session.commit()
        return dashboard_view(session, dashboard, user.id)


@router.post("/{dashboard_id}/analyses", status_code=201)
def add_analysis(
    dashboard_id: int,
    request: DashboardAnalysisCreate,
    user: CurrentUser,
) -> dict[str, object]:
    with get_session() as session:
        dashboard = lock_dashboard(session, dashboard_id, user.id)
        owned_analysis(session, request.analysis_id, user.id)
        existing = session.get(DashboardAnalysis, (dashboard.id, request.analysis_id))
        if existing is None:
            next_position = session.scalar(select(func.max(DashboardAnalysis.position)).where(
                DashboardAnalysis.dashboard_id == dashboard.id,
            ))
            session.add(DashboardAnalysis(
                dashboard_id=dashboard.id,
                analysis_id=request.analysis_id,
                position=(next_position if next_position is not None else -1) + 1,
            ))
            dashboard.updated_at = datetime.utcnow()
            session.commit()
        return dashboard_view(session, dashboard, user.id)


@router.patch("/{dashboard_id}")
def rename_dashboard(dashboard_id: int, request: DashboardRename, user: CurrentUser) -> dict[str, object]:
    name = request.name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="仪表盘名称不能为空")
    with get_session() as session:
        dashboard = lock_dashboard(session, dashboard_id, user.id)
        dashboard.name = name
        session.commit()
        return dashboard_view(session, dashboard, user.id)


@router.patch("/{dashboard_id}/analyses/{analysis_id}")
def move_analysis(
    dashboard_id: int, analysis_id: int, request: DashboardAnalysisMove, user: CurrentUser,
) -> dict[str, object]:
    with get_session() as session:
        dashboard = lock_dashboard(session, dashboard_id, user.id)
        links = session.scalars(
            select(DashboardAnalysis)
            .join(AnalysisOwner, AnalysisOwner.analysis_id == DashboardAnalysis.analysis_id)
            .where(DashboardAnalysis.dashboard_id == dashboard.id, AnalysisOwner.user_id == user.id)
            .order_by(DashboardAnalysis.position, DashboardAnalysis.analysis_id)
            .with_for_update(of=DashboardAnalysis)
        ).all()
        index = next((index for index, link in enumerate(links) if link.analysis_id == analysis_id), None)
        if index is None:
            raise HTTPException(status_code=404, detail="仪表盘中找不到指定分析")
        target = index - 1 if request.direction == "up" else index + 1
        if 0 <= target < len(links):
            links[index], links[target] = links[target], links[index]
            # Reassign positions so older gaps or tied positions cannot make a move ineffective.
            for position, link in enumerate(links):
                link.position = position
            dashboard.updated_at = datetime.utcnow()
            session.commit()
        return dashboard_view(session, dashboard, user.id)


@router.delete("/{dashboard_id}/analyses/{analysis_id}", status_code=204, dependencies=[AppAction])
def remove_analysis(dashboard_id: int, analysis_id: int, user: CurrentUser) -> None:
    with get_session() as session:
        dashboard = lock_dashboard(session, dashboard_id, user.id)
        link = session.get(DashboardAnalysis, (dashboard.id, analysis_id))
        if link is None:
            raise HTTPException(status_code=404, detail="仪表盘中找不到指定分析")
        session.delete(link)
        dashboard.updated_at = datetime.utcnow()
        session.commit()


@router.delete("/{dashboard_id}", status_code=204, dependencies=[AppAction])
def delete_dashboard(dashboard_id: int, user: CurrentUser) -> None:
    with get_session() as session:
        dashboard = lock_dashboard(session, dashboard_id, user.id)
        links = session.scalars(select(DashboardAnalysis).where(
            DashboardAnalysis.dashboard_id == dashboard.id,
        )).all()
        for link in links:
            session.delete(link)
        session.flush()
        session.delete(dashboard)
        session.commit()
