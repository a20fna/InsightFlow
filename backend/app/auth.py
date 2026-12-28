import hashlib
import hmac
import os
import re
import secrets
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, Cookie, Depends, Header, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .database import User, UserSession, get_session


COOKIE = "insightflow_session"
SESSION_AGE = timedelta(days=7)
SECURE_COOKIE = os.getenv("INSIGHTFLOW_SECURE_COOKIE") == "1"
EMAIL_PATTERN = r"[^\s@]+@[^\s@]+\.[^\s@]+"
SessionCookie = Annotated[str | None, Cookie(alias=COOKIE, max_length=100)]
router = APIRouter(prefix="/api/auth")


class Credentials(BaseModel):
    email: str = Field(max_length=254)
    password: str = Field(min_length=8, max_length=128)


class Registration(Credentials):
    name: str = Field(max_length=80)


def now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


def require_app_action(insightflow_action: Annotated[str | None, Header()] = None) -> None:
    # A cross-site HTML form cannot attach this header.
    if insightflow_action != "1":
        raise HTTPException(403, "请求来源无效")


AppAction = Depends(require_app_action)


def password_digest(password: str, salt: bytes) -> str:
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 600_000).hex()


def token_digest(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def public_user(user: User) -> dict[str, str]:
    return {"name": user.name, "email": user.email}


def start_session(session: Session, user: User, response: Response, previous: str | None) -> None:
    expires_at = now()
    session.execute(delete(UserSession).where(UserSession.expires_at <= expires_at))
    if previous:
        session.execute(delete(UserSession).where(UserSession.token_hash == token_digest(previous)))
    token = secrets.token_urlsafe(32)
    session.add(UserSession(token_hash=token_digest(token), user_id=user.id, expires_at=expires_at + SESSION_AGE))
    session.commit()
    response.set_cookie(COOKIE, token, max_age=int(SESSION_AGE.total_seconds()), httponly=True,
                        secure=SECURE_COOKIE, samesite="lax")


def current_user(token: SessionCookie = None) -> User:
    if token:
        with get_session() as session:
            user = session.scalar(select(User).join(UserSession).where(
                UserSession.token_hash == token_digest(token), UserSession.expires_at > now(),
            ))
            if user is not None:
                return user
    raise HTTPException(401, "请先登录")


CurrentUser = Annotated[User, Depends(current_user)]


@router.post("/register", status_code=201, dependencies=[AppAction])
def register(form: Registration, response: Response, token: SessionCookie = None) -> dict[str, str]:
    email, name = form.email.strip().lower(), form.name.strip()
    if not name or not re.fullmatch(EMAIL_PATTERN, email):
        raise HTTPException(422, "请输入姓名和有效邮箱")
    salt = secrets.token_bytes(16)
    with get_session() as session:
        user = User(email=email, name=name, password_hash=f"{salt.hex()}:{password_digest(form.password, salt)}")
        session.add(user)
        try:
            session.flush()
        except IntegrityError as error:
            raise HTTPException(409, "此邮箱已注册") from error
        start_session(session, user, response, token)
        return public_user(user)


@router.post("/login", dependencies=[AppAction])
def login(form: Credentials, response: Response, token: SessionCookie = None) -> dict[str, str]:
    with get_session() as session:
        user = session.scalar(select(User).where(User.email == form.email.strip().lower()))
        salt, expected = user.password_hash.split(":") if user else ("00" * 16, "00" * 32)
        if not hmac.compare_digest(password_digest(form.password, bytes.fromhex(salt)), expected) or user is None:
            raise HTTPException(401, "邮箱或密码错误")
        start_session(session, user, response, token)
        return public_user(user)


@router.get("/me")
def me(user: CurrentUser, response: Response) -> dict[str, str]:
    response.headers["Cache-Control"] = "no-store"
    return public_user(user)


@router.post("/logout", status_code=204, dependencies=[AppAction])
def logout(response: Response, token: SessionCookie = None) -> None:
    if token:
        with get_session() as session:
            session.execute(delete(UserSession).where(UserSession.token_hash == token_digest(token)))
            session.commit()
    response.delete_cookie(COOKIE, httponly=True, secure=SECURE_COOKIE, samesite="lax")
