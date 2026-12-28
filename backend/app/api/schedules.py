from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo

from fastapi import APIRouter, HTTPException
from sqlalchemy import select

from ..analysis import AnalysisError, analyze_frame
from ..auth import AppAction, CurrentUser
from ..database import Dataset, DatasetOwner, ScheduledAnalysis, ScheduledAnalysisRun, WorkspaceDataset, WorkspaceMember, get_session
from ..schemas import ScheduleCreate, ScheduleTiming, ScheduleUpdate
from ..services.datasets import load_dataset
from ..services.scheduler import execute_schedule, schedule_view, utc_now


router = APIRouter(prefix="/api/schedules", dependencies=[AppAction])
LOCAL_TIMEZONE = ZoneInfo("Asia/Shanghai")


def next_run_utc(execution_time: str, now: datetime) -> datetime:
    hour, minute = (int(value) for value in execution_time.split(":"))
    local_now = now.replace(tzinfo=UTC).astimezone(LOCAL_TIMEZONE)
    next_run = datetime.combine(local_now.date(), time(hour, minute), tzinfo=LOCAL_TIMEZONE)
    if next_run <= local_now:
        next_run += timedelta(days=1)
    return next_run.astimezone(UTC).replace(tzinfo=None)


def lock_schedule(session, schedule_id: int, user_id: int) -> ScheduledAnalysis:
    schedule = session.scalar(select(ScheduledAnalysis).where(
        ScheduledAnalysis.id == schedule_id,
        ScheduledAnalysis.user_id == user_id,
    ).with_for_update())
    if schedule is None:
        raise HTTPException(status_code=404, detail="找不到指定定时分析")
    return schedule


@router.get("")
def list_schedules(user: CurrentUser) -> list[dict[str, object]]:
    with get_session() as session:
        schedules = session.scalars(select(ScheduledAnalysis).where(
            ScheduledAnalysis.user_id == user.id,
        ).order_by(ScheduledAnalysis.created_at.desc())).all()
        return [schedule_view(schedule) for schedule in schedules]


@router.post("", status_code=201)
def create_schedule(request: ScheduleCreate, user: CurrentUser) -> dict[str, object]:
    name = request.name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="定时分析名称不能为空")
    frame, dataset_id = load_dataset(request.dataset_id, user.id)
    try:
        analyze_frame(frame, request.question, dataset_id)
    except AnalysisError as error:
        raise HTTPException(status_code=422, detail=f"定时问题必须可由本地规则分析：{error}") from error

    with get_session() as session:
        dataset = session.scalar(
            select(Dataset).where(Dataset.id == dataset_id).with_for_update()
        )
        owner = session.get(DatasetOwner, dataset_id) if dataset_id != "ecommerce-orders" else None
        shared = session.scalar(
            select(WorkspaceDataset.workspace_id)
            .join(WorkspaceMember, WorkspaceMember.workspace_id == WorkspaceDataset.workspace_id)
            .where(WorkspaceDataset.dataset_id == dataset_id, WorkspaceMember.user_id == user.id)
            .limit(1)
        )
        if dataset is None or (
            dataset_id != "ecommerce-orders"
            and (owner is None or owner.user_id != user.id)
            and shared is None
        ):
            raise HTTPException(status_code=404, detail="找不到指定数据集")
        schedule = ScheduledAnalysis(
            user_id=user.id,
            name=name,
            dataset_id=dataset_id,
            question=request.question.strip(),
            interval_minutes=request.interval_days * 1440,
            active=True,
            next_run_at=next_run_utc(request.execution_time, utc_now()),
        )
        session.add(schedule)
        session.commit()
        return schedule_view(schedule)


@router.patch("/{schedule_id}")
def update_schedule(schedule_id: int, request: ScheduleUpdate, user: CurrentUser) -> dict[str, object]:
    with get_session() as session:
        schedule = lock_schedule(session, schedule_id, user.id)
        schedule.active = request.active
        if request.active and schedule.next_run_at <= utc_now():
            interval = timedelta(minutes=schedule.interval_minutes)
            while schedule.next_run_at <= utc_now():
                schedule.next_run_at += interval
        session.commit()
        return schedule_view(schedule)


@router.put("/{schedule_id}/timing")
def update_schedule_timing(schedule_id: int, request: ScheduleTiming, user: CurrentUser) -> dict[str, object]:
    with get_session() as session:
        schedule = lock_schedule(session, schedule_id, user.id)
        interval = request.interval_days * 1440
        current_time = schedule.next_run_at.replace(tzinfo=UTC).astimezone(LOCAL_TIMEZONE).strftime("%H:%M")
        if schedule.interval_minutes != interval or current_time != request.execution_time:
            schedule.interval_minutes = interval
            schedule.next_run_at = next_run_utc(request.execution_time, utc_now())
            session.commit()
        return schedule_view(schedule)


@router.delete("/{schedule_id}", status_code=204)
def delete_schedule(schedule_id: int, user: CurrentUser) -> None:
    with get_session() as session:
        schedule = lock_schedule(session, schedule_id, user.id)
        session.delete(schedule)
        session.commit()


@router.get("/{schedule_id}/runs")
def list_schedule_runs(schedule_id: int, user: CurrentUser) -> list[dict[str, object]]:
    with get_session() as session:
        schedule = session.scalar(select(ScheduledAnalysis.id).where(
            ScheduledAnalysis.id == schedule_id,
            ScheduledAnalysis.user_id == user.id,
        ))
        if schedule is None:
            raise HTTPException(status_code=404, detail="找不到指定定时分析")
        attempts = session.scalars(
            select(ScheduledAnalysisRun)
            .where(ScheduledAnalysisRun.schedule_id == schedule_id)
            .order_by(ScheduledAnalysisRun.started_at.desc(), ScheduledAnalysisRun.id.desc())
            .limit(10)
        ).all()
        return [run_view(attempt) for attempt in attempts]


def run_view(attempt: ScheduledAnalysisRun) -> dict[str, object]:
    return {
        "id": attempt.id,
        "started_at": attempt.started_at.isoformat() + "Z",
        "analysis_id": attempt.analysis_id,
        "error": attempt.error,
    }


@router.post("/{schedule_id}/runs", status_code=201)
def run_schedule_now(schedule_id: int, user: CurrentUser) -> dict[str, object]:
    with get_session() as session, session.begin():
        owned = select(ScheduledAnalysis).where(
            ScheduledAnalysis.id == schedule_id,
            ScheduledAnalysis.user_id == user.id,
        )
        schedule = session.scalar(owned.with_for_update(skip_locked=True))
        if schedule is None:
            if session.scalar(owned) is not None:
                raise HTTPException(status_code=409, detail="计划正在处理，请稍后重试")
            raise HTTPException(status_code=404, detail="找不到指定定时分析")
        # Only the background worker advances next_run_at.
        attempt = execute_schedule(session, schedule)
        session.flush()
        return {"schedule": schedule_view(schedule), "run": run_view(attempt)}
