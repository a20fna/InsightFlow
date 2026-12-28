import json

from fastapi import APIRouter, HTTPException, Query, Response
from sqlalchemy import func, select, update

from ..analysis import AnalysisError, analyze_frame
from ..auth import AppAction, CurrentUser
from ..database import AlertTrigger, AnalysisOwner, AnalysisRun, DashboardAnalysis, WorkspaceAnalysis, WorkspaceMember, get_session
from ..schemas import AnalysisRequest
from ..services.model_interpreter import ModelInterpretationError, interpret_question, model_fallback_name
from ..services.datasets import load_dataset
from ..services.analysis_store import save_analysis_result


router = APIRouter(prefix="/api")


@router.post("/analyze", dependencies=[AppAction])
def analyze(request: AnalysisRequest, user: CurrentUser) -> dict[str, object]:
    frame, dataset_id = load_dataset(request.dataset_id, user.id)
    try:
        result = analyze_frame(frame, request.question, dataset_id)
    except AnalysisError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    return save_analysis_result(request.question, result, user.id)


@router.post("/analyze/ai-fallback", dependencies=[AppAction])
def analyze_with_ai_fallback(request: AnalysisRequest, user: CurrentUser) -> dict[str, object]:
    if model_fallback_name() is None:
        raise HTTPException(status_code=503, detail="尚未配置 AI 模型服务。")
    frame, dataset_id = load_dataset(request.dataset_id, user.id)
    try:
        model_result = interpret_question(request.question, frame)
    except ModelInterpretationError as error:
        raise HTTPException(status_code=503, detail=f"AI 模型暂不可用。{error}。") from error
    if model_result["mode"] == "analysis":
        try:
            result = analyze_frame(frame, model_result["question"], dataset_id)
        except AnalysisError:
            if not model_result.get("answer"):
                raise HTTPException(status_code=422, detail="模型整理的问题未通过本地校验，且没有提供自然语言回答。")
            result = make_ai_answer(
                request.question, model_result["answer"], frame, dataset_id,
                int(model_result["included_rows"]),
            )
        else:
            result["question"] = request.question
            result["interpreted_question"] = model_result["question"]
            result["steps"].insert(1, "用户确认后由 GPTComing 整理问题，并经本地分析器校验")
    else:
        result = make_ai_answer(
            request.question, model_result["answer"], frame, dataset_id,
            int(model_result["included_rows"]),
        )
    return save_analysis_result(request.question, result, user.id)


def make_ai_answer(question: str, answer: str, frame, dataset_id: str, included_rows: int) -> dict[str, object]:
    total_rows = len(frame)
    data_complete = included_rows == total_rows
    scope = f"发送 {included_rows:,} / {total_rows:,} 行" if not data_complete else f"完整数据集，共 {total_rows:,} 行"
    limitation = "" if data_complete else f"模型仅收到前 {included_rows:,} 行，结论可能无法代表完整数据集。"
    return {
        "mode": "ai_answer",
        "question": question,
        "summary": answer[:500],
        "ai_answer": answer,
        "ai_limitation": limitation,
        "metrics": [],
        "insights": [],
        "chart": {"title": "GPTComing 自然语言回答", "unit": "文本", "items": []},
        "evidence": {
            "dataset": dataset_id,
            "rows_scanned": total_rows,
            "rows_matched": included_rows,
            "fields": [str(column) for column in frame.columns],
            "method": "GPTComing 根据用户确认发送的数据内容生成回答",
            "filters": [f"发送数据范围：{scope}"],
        },
        "steps": [
            "读取所选数据集字段与记录",
            f"用户确认后发送 {included_rows:,} 行数据至 GPTComing",
            "由 GPTComing 生成自然语言回答",
        ],
    }


@router.get("/analysis/capabilities")
def analysis_capabilities(user: CurrentUser) -> dict[str, object]:
    model_name = model_fallback_name()
    return {
        "local_rules": True,
        "model_fallback_enabled": model_name is not None,
        "model_name": model_name,
        "model_service_type": "GPTComing（OpenAI 兼容 API）" if model_name is not None else None,
        "may_incur_cost": model_name is not None,
    }


@router.get("/analyses")
def analysis_history(user: CurrentUser) -> list[dict[str, object]]:
    with get_session() as session:
        runs = session.scalars(select(AnalysisRun).join(AnalysisOwner).where(
            AnalysisOwner.user_id == user.id,
        ).order_by(AnalysisRun.created_at.desc()).limit(50)).all()
        return [{
            "id": run.id,
            "question": run.question,
            "summary": run.summary,
            "created_at": run.created_at.isoformat(),
        } for run in runs]


@router.get("/analyses/search")
def search_analysis_history(
    user: CurrentUser,
    query: str = Query(default="", max_length=200),
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=5, ge=1, le=50),
) -> dict[str, object]:
    conditions = [AnalysisOwner.user_id == user.id]
    search_text = query.strip()
    if search_text:
        # Treat user input literally so percent and underscore do not become wildcards.
        escaped = search_text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        pattern = f"%{escaped}%"
        conditions.append(
            AnalysisRun.question.ilike(pattern, escape="\\")
            | AnalysisRun.summary.ilike(pattern, escape="\\")
        )

    with get_session() as session:
        total = session.scalar(
            select(func.count(AnalysisRun.id))
            .join(AnalysisOwner)
            .where(*conditions)
        ) or 0
        runs = session.scalars(
            select(AnalysisRun)
            .join(AnalysisOwner)
            .where(*conditions)
            .order_by(AnalysisRun.created_at.desc(), AnalysisRun.id.desc())
            .offset(offset)
            .limit(limit)
        ).all()
        return {
            "items": [{
                "id": run.id,
                "question": run.question,
                "summary": run.summary,
                "created_at": run.created_at.isoformat(),
            } for run in runs],
            "total": total,
        }


@router.get("/analyses/{analysis_id}")
def analysis_detail(analysis_id: int, user: CurrentUser) -> dict[str, object]:
    with get_session() as session:
        run = session.scalar(select(AnalysisRun).join(AnalysisOwner).where(
            AnalysisRun.id == analysis_id, AnalysisOwner.user_id == user.id,
        ))
        if run is None:
            # Shared results are readable to current workspace members while their share exists.
            run = session.scalar(
                select(AnalysisRun)
                .join(WorkspaceAnalysis, WorkspaceAnalysis.analysis_id == AnalysisRun.id)
                .join(WorkspaceMember, WorkspaceMember.workspace_id == WorkspaceAnalysis.workspace_id)
                .where(AnalysisRun.id == analysis_id, WorkspaceMember.user_id == user.id)
            )
        if run is None:
            raise HTTPException(status_code=404, detail="找不到指定分析记录")
        try:
            return json.loads(run.result_json)
        except json.JSONDecodeError as error:
            raise HTTPException(status_code=500, detail="分析记录内容无效") from error


@router.delete("/analyses/{analysis_id}", status_code=204, dependencies=[AppAction])
def delete_analysis(analysis_id: int, user: CurrentUser) -> Response:
    with get_session() as session:
        owner = session.get(AnalysisOwner, analysis_id)
        if owner is None or owner.user_id != user.id:
            raise HTTPException(status_code=404, detail="找不到指定分析记录")
        run = session.get(AnalysisRun, analysis_id, with_for_update=True)
        if run is None:
            raise HTTPException(status_code=404, detail="找不到指定分析记录")
        session.query(DashboardAnalysis).filter(DashboardAnalysis.analysis_id == analysis_id).delete()
        session.query(WorkspaceAnalysis).filter(WorkspaceAnalysis.analysis_id == analysis_id).delete()
        session.execute(update(AlertTrigger).where(AlertTrigger.analysis_id == analysis_id).values(analysis_id=None))
        session.delete(owner)
        session.flush()
        session.delete(run)
        session.commit()
    return Response(status_code=204)
