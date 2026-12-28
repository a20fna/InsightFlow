from datetime import UTC, datetime, timedelta
import logging
from threading import Event, Thread
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..analysis import AnalysisError, analyze_frame
from ..database import ScheduledAnalysis, ScheduledAnalysisRun, get_session
from .datasets import load_dataset
from .analysis_store import store_analysis_result


logger = logging.getLogger(__name__)
_stop_event = Event()
_scheduler_thread: Thread | None = None


def utc_now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


def schedule_view(schedule: ScheduledAnalysis) -> dict[str, object]:
    scheduled_local = schedule.next_run_at.replace(tzinfo=UTC).astimezone(ZoneInfo("Asia/Shanghai")).strftime("%H:%M")
    return {
        "id": schedule.id,
        "name": schedule.name,
        "dataset_id": schedule.dataset_id,
        "question": schedule.question,
        "interval_days": max(1, schedule.interval_minutes // 1440),
        "execution_time": scheduled_local,
        "active": schedule.active,
        "next_run_at": schedule.next_run_at.isoformat(),
        "last_run_at": schedule.last_run_at.isoformat() if schedule.last_run_at else None,
        "last_error": schedule.last_error,
    }


def execute_schedule(session: Session, schedule: ScheduledAnalysis) -> ScheduledAnalysisRun:
    """Run a locked plan and record the outcome in the caller's transaction."""
    attempt = ScheduledAnalysisRun(schedule_id=schedule.id, started_at=utc_now())
    try:
        frame, dataset_id = load_dataset(schedule.dataset_id, schedule.user_id)
        result = analyze_frame(frame, schedule.question, dataset_id)
    except AnalysisError as error:
        attempt.error = str(error)[:500]
    except (HTTPException, OSError, ValueError, KeyError) as error:
        logger.warning("Scheduled analysis %s failed: %s", schedule.id, error)
        attempt.error = str(getattr(error, "detail", error))[:500]
    else:
        attempt.analysis_id = store_analysis_result(session, schedule.question, result, schedule.user_id)

    schedule.last_run_at = attempt.started_at
    schedule.last_error = attempt.error
    session.add(attempt)
    return attempt


def run_due_schedules(limit: int = 10) -> int:
    """Record each attempt and advance its schedule in one transaction."""
    now = utc_now()
    completed = 0
    for _ in range(limit):
        with get_session() as session, session.begin():
            schedule = session.scalar(
                select(ScheduledAnalysis)
                .where(ScheduledAnalysis.active.is_(True), ScheduledAnalysis.next_run_at <= now)
                .order_by(ScheduledAnalysis.next_run_at, ScheduledAnalysis.id)
                .limit(1)
                .with_for_update(skip_locked=True)
            )
            if schedule is None:
                break
            attempt = execute_schedule(session, schedule)
            if attempt.analysis_id is not None:
                completed += 1

            # Advance from the planned time to preserve the selected clock minute.
            interval = timedelta(minutes=schedule.interval_minutes)
            missed_intervals = (now - schedule.next_run_at) // interval
            schedule.next_run_at += (missed_intervals + 1) * interval
    return completed


def scheduler_loop() -> None:
    while not _stop_event.is_set():
        try:
            run_due_schedules()
        except Exception:
            logger.exception("Scheduled analysis worker encountered an error")
        _stop_event.wait(30)


def start_scheduler() -> None:
    global _scheduler_thread
    if _scheduler_thread is not None and _scheduler_thread.is_alive():
        return
    _stop_event.clear()
    _scheduler_thread = Thread(target=scheduler_loop, name="insightflow-scheduler", daemon=True)
    _scheduler_thread.start()


def stop_scheduler() -> None:
    _stop_event.set()
    if _scheduler_thread is not None:
        _scheduler_thread.join(timeout=5)
