import re

from fastapi import APIRouter, HTTPException
from sqlalchemy import or_, select

from ..auth import AppAction, CurrentUser
from ..database import AnalysisOwner, AnalysisRun, Dataset, DatasetOwner, ScheduledAnalysis, User, Workspace, WorkspaceAnalysis, WorkspaceAnalysisComment, WorkspaceDataset, WorkspaceInvitation, WorkspaceMember, get_session
from ..schemas import WorkspaceAnalysisShare, WorkspaceCommentCreate, WorkspaceCreate, WorkspaceInvite, WorkspaceMemberRole, WorkspaceOwnerTransfer, WorkspaceRename


router = APIRouter(prefix="/api/workspaces", dependencies=[AppAction])
invitation_router = APIRouter(prefix="/api/workspace-invitations", dependencies=[AppAction])
EMAIL_PATTERN = r"[^\s@]+@[^\s@]+\.[^\s@]+"


def require_member(session, workspace_id: int, user_id: int) -> WorkspaceMember:
    member = session.get(WorkspaceMember, (workspace_id, user_id))
    if member is None:
        raise HTTPException(status_code=404, detail="找不到指定协作空间")
    return member


def require_manager(session, workspace_id: int, user_id: int) -> WorkspaceMember:
    member = require_member(session, workspace_id, user_id)
    if member.role not in {"owner", "admin"}:
        raise HTTPException(status_code=403, detail="只有空间所有者或管理员可以管理成员和共享数据")
    return member


def workspace_view(session, workspace: Workspace, user_id: int) -> dict[str, object]:
    current = require_member(session, workspace.id, user_id)
    rows = session.execute(
        select(WorkspaceMember, User)
        .join(User, User.id == WorkspaceMember.user_id)
        .where(WorkspaceMember.workspace_id == workspace.id)
        .order_by(WorkspaceMember.joined_at, User.id)
    ).all()
    shared_rows = session.execute(
        select(WorkspaceDataset, Dataset)
        .join(Dataset, Dataset.id == WorkspaceDataset.dataset_id)
        .where(WorkspaceDataset.workspace_id == workspace.id)
        .order_by(Dataset.name)
    ).all()
    analysis_rows = session.execute(
        select(WorkspaceAnalysis, AnalysisRun, User)
        .join(AnalysisRun, AnalysisRun.id == WorkspaceAnalysis.analysis_id)
        .join(User, User.id == WorkspaceAnalysis.shared_by)
        .where(WorkspaceAnalysis.workspace_id == workspace.id)
        .order_by(WorkspaceAnalysis.shared_at.desc(), WorkspaceAnalysis.analysis_id.desc())
    ).all()
    comment_rows = session.execute(
        select(WorkspaceAnalysisComment, User)
        .join(User, User.id == WorkspaceAnalysisComment.user_id)
        .where(WorkspaceAnalysisComment.workspace_id == workspace.id)
        .order_by(WorkspaceAnalysisComment.created_at, WorkspaceAnalysisComment.id)
    ).all()
    comments_by_analysis: dict[int, list[dict[str, object]]] = {}
    for comment, author in comment_rows:
        comments_by_analysis.setdefault(comment.analysis_id, []).append({
            "id": comment.id, "user_id": comment.user_id, "author": author.name,
            "body": comment.body, "created_at": comment.created_at.isoformat(),
            "can_delete": comment.user_id == user_id or current.role in {"owner", "admin"},
        })
    invitations = []
    if current.role in {"owner", "admin"}:
        invitations = session.execute(
            select(WorkspaceInvitation, User)
            .join(User, User.id == WorkspaceInvitation.invitee_user_id)
            .where(WorkspaceInvitation.workspace_id == workspace.id, WorkspaceInvitation.status == "pending")
            .order_by(WorkspaceInvitation.created_at.desc())
        ).all()
    return {
        "id": workspace.id,
        "name": workspace.name,
        "role": current.role,
        "created_at": workspace.created_at.isoformat(),
        "members": [{"user_id": member.user_id, "name": person.name, "email": person.email, "role": member.role}
                    for member, person in rows],
        "datasets": [{"id": dataset.id, "name": dataset.name, "rows": dataset.row_count,
                       "shared_by": link.shared_by, "shared_at": link.shared_at.isoformat()}
                      for link, dataset in shared_rows],
        "analyses": [{"id": analysis.id, "question": analysis.question, "summary": analysis.summary,
                       "created_at": analysis.created_at.isoformat(), "shared_by": link.shared_by,
                       "shared_by_name": sharer.name, "can_unshare": link.shared_by == user_id or current.role in {"owner", "admin"},
                       "comments": comments_by_analysis.get(analysis.id, [])}
                      for link, analysis, sharer in analysis_rows],
        "invitations": [{"id": invitation.id, "user_id": invited.id, "name": invited.name,
                         "email": invited.email, "created_at": invitation.created_at.isoformat()}
                        for invitation, invited in invitations],
    }


@router.get("")
def list_workspaces(user: CurrentUser) -> list[dict[str, object]]:
    with get_session() as session:
        spaces = session.scalars(
            select(Workspace).join(WorkspaceMember)
            .where(WorkspaceMember.user_id == user.id)
            .order_by(Workspace.created_at, Workspace.id)
        ).all()
        return [workspace_view(session, item, user.id) for item in spaces]


@invitation_router.get("")
def list_invitations(user: CurrentUser) -> list[dict[str, object]]:
    with get_session() as session:
        rows = session.execute(
            select(WorkspaceInvitation, Workspace, User)
            .join(Workspace, Workspace.id == WorkspaceInvitation.workspace_id)
            .join(User, User.id == WorkspaceInvitation.invited_by)
            .where(WorkspaceInvitation.invitee_user_id == user.id, WorkspaceInvitation.status == "pending")
            .order_by(WorkspaceInvitation.created_at.desc())
        ).all()
        return [{"id": invitation.id, "workspace_id": workspace.id, "workspace_name": workspace.name,
                 "invited_by": inviter.name, "created_at": invitation.created_at.isoformat()}
                for invitation, workspace, inviter in rows]


@invitation_router.post("/{invitation_id}/accept")
def accept_invitation(invitation_id: int, user: CurrentUser) -> dict[str, object]:
    with get_session() as session:
        invitation = session.scalar(select(WorkspaceInvitation).where(
            WorkspaceInvitation.id == invitation_id,
            WorkspaceInvitation.invitee_user_id == user.id,
            WorkspaceInvitation.status == "pending",
        ).with_for_update())
        if invitation is None:
            raise HTTPException(status_code=404, detail="找不到待处理的协作空间邀请")
        if session.get(WorkspaceMember, (invitation.workspace_id, user.id)) is None:
            session.add(WorkspaceMember(workspace_id=invitation.workspace_id, user_id=user.id, role="member"))
        invitation.status = "accepted"
        session.commit()
        return workspace_view(session, session.get(Workspace, invitation.workspace_id), user.id)


@invitation_router.delete("/{invitation_id}", status_code=204)
def decline_invitation(invitation_id: int, user: CurrentUser) -> None:
    with get_session() as session:
        invitation = session.scalar(select(WorkspaceInvitation).where(
            WorkspaceInvitation.id == invitation_id,
            WorkspaceInvitation.invitee_user_id == user.id,
            WorkspaceInvitation.status == "pending",
        ).with_for_update())
        if invitation is None:
            raise HTTPException(status_code=404, detail="找不到待处理的协作空间邀请")
        invitation.status = "declined"
        session.commit()


@router.post("", status_code=201)
def create_workspace(request: WorkspaceCreate, user: CurrentUser) -> dict[str, object]:
    name = request.name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="协作空间名称不能为空")
    with get_session() as session:
        workspace = Workspace(name=name, created_by=user.id)
        session.add(workspace)
        session.flush()
        session.add(WorkspaceMember(workspace_id=workspace.id, user_id=user.id, role="owner"))
        session.commit()
        return workspace_view(session, workspace, user.id)


@router.patch("/{workspace_id}")
def rename_workspace(workspace_id: int, request: WorkspaceRename, user: CurrentUser) -> dict[str, object]:
    name = request.name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="协作空间名称不能为空")
    with get_session() as session:
        current = require_member(session, workspace_id, user.id)
        if current.role != "owner":
            raise HTTPException(status_code=403, detail="只有空间所有者可以修改空间名称")
        workspace = session.get(Workspace, workspace_id, with_for_update=True)
        workspace.name = name
        session.commit()
        return workspace_view(session, workspace, user.id)


@router.patch("/{workspace_id}/owner")
def transfer_workspace_owner(workspace_id: int, request: WorkspaceOwnerTransfer, user: CurrentUser) -> dict[str, object]:
    with get_session() as session:
        current = require_member(session, workspace_id, user.id)
        if current.role != "owner":
            raise HTTPException(status_code=403, detail="只有当前空间所有者可以转移所有权")
        if request.user_id == user.id:
            raise HTTPException(status_code=422, detail="请选择其他空间成员")
        target = session.get(WorkspaceMember, (workspace_id, request.user_id))
        if target is None:
            raise HTTPException(status_code=404, detail="目标账号不是该空间成员")
        workspace = session.get(Workspace, workspace_id, with_for_update=True)
        current.role = "admin"
        target.role = "owner"
        workspace.created_by = target.user_id
        session.commit()
        return workspace_view(session, workspace, user.id)


@router.delete("/{workspace_id}", status_code=204)
def delete_workspace(workspace_id: int, user: CurrentUser) -> None:
    with get_session() as session:
        current = require_member(session, workspace_id, user.id)
        if current.role != "owner":
            raise HTTPException(status_code=403, detail="只有空间所有者可以删除空间")
        shared_dataset_ids = select(WorkspaceDataset.dataset_id).where(WorkspaceDataset.workspace_id == workspace_id)
        schedule_names = session.scalars(
            select(ScheduledAnalysis.name)
            .join(WorkspaceMember, WorkspaceMember.user_id == ScheduledAnalysis.user_id)
            .outerjoin(DatasetOwner, DatasetOwner.dataset_id == ScheduledAnalysis.dataset_id)
            .where(WorkspaceMember.workspace_id == workspace_id, ScheduledAnalysis.dataset_id.in_(shared_dataset_ids))
            .where(or_(DatasetOwner.user_id.is_(None), DatasetOwner.user_id != ScheduledAnalysis.user_id))
        ).all()
        if schedule_names:
            raise HTTPException(status_code=409, detail=f"空间数据集仍被定时计划「{'、'.join(dict.fromkeys(schedule_names))}」使用，请先调整计划。")
        session.query(WorkspaceInvitation).filter(WorkspaceInvitation.workspace_id == workspace_id).delete()
        session.query(WorkspaceAnalysisComment).filter(WorkspaceAnalysisComment.workspace_id == workspace_id).delete()
        session.query(WorkspaceAnalysis).filter(WorkspaceAnalysis.workspace_id == workspace_id).delete()
        session.query(WorkspaceDataset).filter(WorkspaceDataset.workspace_id == workspace_id).delete()
        session.query(WorkspaceMember).filter(WorkspaceMember.workspace_id == workspace_id).delete()
        session.delete(session.get(Workspace, workspace_id))
        session.commit()


@router.delete("/{workspace_id}/leave", status_code=204)
def leave_workspace(workspace_id: int, user: CurrentUser) -> None:
    with get_session() as session:
        member = require_member(session, workspace_id, user.id)
        if member.role == "owner":
            raise HTTPException(status_code=409, detail="空间所有者需先删除空间或转移所有权")
        schedules = session.scalars(
            select(ScheduledAnalysis.name)
            .join(WorkspaceDataset, WorkspaceDataset.dataset_id == ScheduledAnalysis.dataset_id)
            .outerjoin(DatasetOwner, DatasetOwner.dataset_id == ScheduledAnalysis.dataset_id)
            .where(WorkspaceDataset.workspace_id == workspace_id, ScheduledAnalysis.user_id == user.id)
            .where(or_(DatasetOwner.user_id.is_(None), DatasetOwner.user_id != user.id))
        ).all()
        if schedules:
            raise HTTPException(status_code=409, detail=f"你的定时计划「{'、'.join(dict.fromkeys(schedules))}」正在使用空间数据集，请先调整计划。")
        session.delete(member)
        session.commit()


@router.post("/{workspace_id}/invitations", status_code=201)
def invite_member(workspace_id: int, request: WorkspaceInvite, user: CurrentUser) -> dict[str, object]:
    email = request.email.strip().lower()
    if not re.fullmatch(EMAIL_PATTERN, email):
        raise HTTPException(status_code=422, detail="请输入有效邮箱地址")
    with get_session() as session:
        require_manager(session, workspace_id, user.id)
        invited = session.scalar(select(User).where(User.email == email))
        if invited is None:
            raise HTTPException(status_code=404, detail="该邮箱尚未注册 InsightFlow 账号")
        if session.get(WorkspaceMember, (workspace_id, invited.id)) is not None:
            raise HTTPException(status_code=409, detail="该账号已经是空间成员")
        pending = session.scalar(select(WorkspaceInvitation.id).where(
            WorkspaceInvitation.workspace_id == workspace_id,
            WorkspaceInvitation.invitee_user_id == invited.id,
            WorkspaceInvitation.status == "pending",
        ))
        if pending is not None:
            raise HTTPException(status_code=409, detail="该账号已有待处理邀请")
        session.add(WorkspaceInvitation(
            workspace_id=workspace_id, invitee_user_id=invited.id, invited_by=user.id, status="pending",
        ))
        session.commit()
        workspace = session.get(Workspace, workspace_id)
        return workspace_view(session, workspace, user.id)


@router.patch("/{workspace_id}/members/{member_id}")
def update_member_role(workspace_id: int, member_id: int, request: WorkspaceMemberRole,
                       user: CurrentUser) -> dict[str, object]:
    with get_session() as session:
        require_manager(session, workspace_id, user.id)
        member = session.get(WorkspaceMember, (workspace_id, member_id))
        if member is None:
            raise HTTPException(status_code=404, detail="找不到指定空间成员")
        if member.role == "owner":
            raise HTTPException(status_code=409, detail="空间所有者角色不可修改")
        member.role = request.role
        session.commit()
        return workspace_view(session, session.get(Workspace, workspace_id), user.id)


@router.delete("/{workspace_id}/invitations/{invitation_id}", status_code=204)
def cancel_invitation(workspace_id: int, invitation_id: int, user: CurrentUser) -> None:
    with get_session() as session:
        require_manager(session, workspace_id, user.id)
        invitation = session.scalar(select(WorkspaceInvitation).where(
            WorkspaceInvitation.id == invitation_id,
            WorkspaceInvitation.workspace_id == workspace_id,
            WorkspaceInvitation.status == "pending",
        ).with_for_update())
        if invitation is None:
            raise HTTPException(status_code=404, detail="找不到待处理邀请")
        invitation.status = "cancelled"
        session.commit()


@router.delete("/{workspace_id}/members/{member_id}", status_code=204)
def remove_member(workspace_id: int, member_id: int, user: CurrentUser) -> None:
    with get_session() as session:
        require_manager(session, workspace_id, user.id)
        member = session.get(WorkspaceMember, (workspace_id, member_id))
        if member is None:
            raise HTTPException(status_code=404, detail="找不到指定空间成员")
        if member.role == "owner":
            raise HTTPException(status_code=409, detail="空间所有者不能移出空间")
        schedules = session.scalars(
            select(ScheduledAnalysis.name)
            .join(WorkspaceDataset, WorkspaceDataset.dataset_id == ScheduledAnalysis.dataset_id)
            .outerjoin(DatasetOwner, DatasetOwner.dataset_id == ScheduledAnalysis.dataset_id)
            .where(WorkspaceDataset.workspace_id == workspace_id, ScheduledAnalysis.user_id == member_id)
            .where(or_(DatasetOwner.user_id.is_(None), DatasetOwner.user_id != member_id))
        ).all()
        if schedules:
            raise HTTPException(status_code=409, detail=f"该成员的定时计划「{'、'.join(dict.fromkeys(schedules))}」正在使用空间数据集，请先停用或删除计划。")
        session.delete(member)
        session.commit()


@router.post("/{workspace_id}/datasets/{dataset_id}", status_code=201)
def share_dataset(workspace_id: int, dataset_id: str, user: CurrentUser) -> dict[str, object]:
    with get_session() as session:
        require_manager(session, workspace_id, user.id)
        owner = session.get(DatasetOwner, dataset_id)
        if owner is None or owner.user_id != user.id:
            raise HTTPException(status_code=404, detail="只能共享自己拥有的数据集")
        if session.get(Dataset, dataset_id) is None:
            raise HTTPException(status_code=404, detail="找不到指定数据集")
        if session.get(WorkspaceDataset, (workspace_id, dataset_id)) is None:
            session.add(WorkspaceDataset(workspace_id=workspace_id, dataset_id=dataset_id, shared_by=user.id))
            session.commit()
        workspace = session.get(Workspace, workspace_id)
        return workspace_view(session, workspace, user.id)


@router.delete("/{workspace_id}/datasets/{dataset_id}", status_code=204)
def unshare_dataset(workspace_id: int, dataset_id: str, user: CurrentUser) -> None:
    with get_session() as session:
        require_manager(session, workspace_id, user.id)
        # Schedule creation takes the same dataset row lock before checking team access.
        session.scalar(select(Dataset).where(Dataset.id == dataset_id).with_for_update())
        link = session.get(WorkspaceDataset, (workspace_id, dataset_id))
        if link is None:
            raise HTTPException(status_code=404, detail="该数据集未在此空间共享")
        dataset_owner = session.get(DatasetOwner, dataset_id)
        owner_id = dataset_owner.user_id if dataset_owner is not None else None
        schedule_query = (
            select(ScheduledAnalysis.name)
            .join(WorkspaceMember, WorkspaceMember.user_id == ScheduledAnalysis.user_id)
            .join(WorkspaceDataset, WorkspaceDataset.workspace_id == WorkspaceMember.workspace_id)
            .where(
                WorkspaceMember.workspace_id == workspace_id,
                WorkspaceDataset.dataset_id == dataset_id,
                ScheduledAnalysis.dataset_id == dataset_id,
            )
        )
        if owner_id is not None:
            schedule_query = schedule_query.where(ScheduledAnalysis.user_id != owner_id)
        schedules = session.scalars(schedule_query).all()
        if schedules:
            raise HTTPException(status_code=409, detail=f"数据集正被成员定时计划「{'、'.join(dict.fromkeys(schedules))}」使用，请先调整计划。")
        session.delete(link)
        session.commit()


@router.get("/{workspace_id}/analyses")
def list_shared_analyses(workspace_id: int, user: CurrentUser) -> dict[str, object]:
    with get_session() as session:
        require_member(session, workspace_id, user.id)
        return workspace_view(session, session.get(Workspace, workspace_id), user.id)


@router.post("/{workspace_id}/analyses", status_code=201)
def share_analysis(workspace_id: int, request: WorkspaceAnalysisShare, user: CurrentUser) -> dict[str, object]:
    with get_session() as session:
        require_member(session, workspace_id, user.id)
        analysis = session.scalar(select(AnalysisRun).join(AnalysisOwner).where(
            AnalysisRun.id == request.analysis_id, AnalysisOwner.user_id == user.id,
        ))
        if analysis is None:
            raise HTTPException(status_code=404, detail="只能共享自己创建的分析记录")
        existing = session.get(WorkspaceAnalysis, (workspace_id, request.analysis_id))
        if existing is None:
            session.add(WorkspaceAnalysis(workspace_id=workspace_id, analysis_id=request.analysis_id, shared_by=user.id))
            session.commit()
        return workspace_view(session, session.get(Workspace, workspace_id), user.id)


@router.delete("/{workspace_id}/analyses/{analysis_id}", status_code=204)
def unshare_analysis(workspace_id: int, analysis_id: int, user: CurrentUser) -> None:
    with get_session() as session:
        current = require_member(session, workspace_id, user.id)
        link = session.get(WorkspaceAnalysis, (workspace_id, analysis_id))
        if link is None:
            raise HTTPException(status_code=404, detail="该分析未在此空间共享")
        if current.role not in {"owner", "admin"} and link.shared_by != user.id:
            raise HTTPException(status_code=403, detail="只能撤回自己共享的分析")
        session.query(WorkspaceAnalysisComment).filter(
            WorkspaceAnalysisComment.workspace_id == workspace_id,
            WorkspaceAnalysisComment.analysis_id == analysis_id,
        ).delete()
        session.delete(link)
        session.commit()


@router.post("/{workspace_id}/analyses/{analysis_id}/comments", status_code=201)
def add_analysis_comment(workspace_id: int, analysis_id: int, request: WorkspaceCommentCreate,
                         user: CurrentUser) -> dict[str, object]:
    body = request.body.strip()
    if not body:
        raise HTTPException(status_code=422, detail="评论内容不能为空")
    with get_session() as session:
        require_member(session, workspace_id, user.id)
        if session.get(WorkspaceAnalysis, (workspace_id, analysis_id)) is None:
            raise HTTPException(status_code=404, detail="该分析未在此空间共享")
        session.add(WorkspaceAnalysisComment(
            workspace_id=workspace_id, analysis_id=analysis_id, user_id=user.id, body=body,
        ))
        session.commit()
        return workspace_view(session, session.get(Workspace, workspace_id), user.id)


@router.delete("/{workspace_id}/analyses/{analysis_id}/comments/{comment_id}", status_code=204)
def delete_analysis_comment(workspace_id: int, analysis_id: int, comment_id: int, user: CurrentUser) -> None:
    with get_session() as session:
        current = require_member(session, workspace_id, user.id)
        comment = session.get(WorkspaceAnalysisComment, comment_id)
        if comment is None or comment.workspace_id != workspace_id or comment.analysis_id != analysis_id:
            raise HTTPException(status_code=404, detail="找不到指定评论")
        if comment.user_id != user.id and current.role not in {"owner", "admin"}:
            raise HTTPException(status_code=403, detail="只能删除自己的评论")
        session.delete(comment)
        session.commit()
