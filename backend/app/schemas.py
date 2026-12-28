from typing import Literal

from pydantic import BaseModel, Field, SecretStr

from .analysis import MAX_QUESTION_LENGTH


class AnalysisRequest(BaseModel):
    question: str = Field(min_length=2, max_length=MAX_QUESTION_LENGTH)
    dataset_id: str = "ecommerce-orders"


class AlertItem(BaseModel):
    label: str = Field(min_length=1, max_length=200)
    value: float


class AlertEvaluationRequest(BaseModel):
    items: list[AlertItem] = Field(max_length=500)
    operator: Literal[">", ">=", "<", "<=", "="]
    threshold: float


class AlertEvaluationResponse(BaseModel):
    triggered: list[AlertItem]
    matched: int
    total: int


class AlertRuleCreate(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    metric_label: str = Field(min_length=1, max_length=200)
    operator: Literal[">", ">=", "<", "<=", "="]
    threshold: float


class AlertRuleCheck(BaseModel):
    items: list[AlertItem] = Field(max_length=500)
    analysis_id: int | None = None


class AlertRuleUpdate(BaseModel):
    active: bool


class DashboardRename(BaseModel):
    name: str = Field(min_length=1, max_length=160)


class DashboardCreate(DashboardRename):
    analysis_id: int


class DashboardAnalysisCreate(BaseModel):
    analysis_id: int


class DashboardAnalysisMove(BaseModel):
    direction: Literal["up", "down"]


class ScheduleTiming(BaseModel):
    interval_days: int = Field(ge=1, le=365)
    execution_time: str = Field(pattern=r"^(?:[01][0-9]|2[0-3]):[0-5][0-9]$")


class ScheduleCreate(ScheduleTiming):
    name: str = Field(min_length=1, max_length=160)
    dataset_id: str = Field(min_length=1, max_length=80)
    question: str = Field(min_length=2, max_length=MAX_QUESTION_LENGTH)


class ScheduleUpdate(BaseModel):
    active: bool


class PostgreSQLTableRequest(BaseModel):
    host: str = Field(min_length=1, max_length=255)
    port: int = Field(default=5432, ge=1, le=65535)
    database: str = Field(min_length=1, max_length=160)
    username: str = Field(min_length=1, max_length=160)
    password: SecretStr = Field(default=SecretStr(""), max_length=500)


class PostgreSQLImportRequest(PostgreSQLTableRequest):
    schema_name: str = Field(min_length=1, max_length=160)
    table_name: str = Field(min_length=1, max_length=160)


class DatasetJoinRequest(BaseModel):
    left_dataset_id: str = Field(min_length=1, max_length=80)
    right_dataset_id: str = Field(min_length=1, max_length=80)
    left_key: str = Field(min_length=1, max_length=500)
    right_key: str = Field(min_length=1, max_length=500)
    how: Literal["left", "inner"] = "left"


class DatasetJoinCreate(DatasetJoinRequest):
    name: str = Field(min_length=1, max_length=160)


class WorkspaceCreate(BaseModel):
    name: str = Field(min_length=1, max_length=160)


class WorkspaceInvite(BaseModel):
    email: str = Field(min_length=3, max_length=254)


class WorkspaceMemberRole(BaseModel):
    role: Literal["admin", "member"]


class WorkspaceRename(BaseModel):
    name: str = Field(min_length=1, max_length=160)


class WorkspaceAnalysisShare(BaseModel):
    analysis_id: int


class WorkspaceCommentCreate(BaseModel):
    body: str = Field(min_length=1, max_length=2000)


class WorkspaceOwnerTransfer(BaseModel):
    user_id: int



class CleaningRules(BaseModel):
    key: str | None = None
    keep: Literal["first", "last"] = "first"
    strategy: Literal["drop", "mean", "median", "mode", "custom"] = "drop"
    replacement: str = Field(default="", max_length=160)
    duplicates: bool = True
    missing: bool = True
    field: str | None = None


class CleaningCreate(CleaningRules):
    name: str = Field(min_length=1, max_length=160)


class DatasetFilter(BaseModel):
    field: str | None = None
    operator: Literal["contains", "equals", "gte", "lte", "missing", "present"] = "contains"
    value: str = Field(default="", max_length=200)


class DatasetView(BaseModel):
    filters: list[DatasetFilter] = Field(default_factory=list, max_length=20)
    field: str | None = None
    operator: Literal["contains", "equals", "gte", "lte", "missing", "present"] = "contains"
    value: str = Field(default="", max_length=200)
    sort: str | None = None
    descending: bool = False


class DatasetViewCreate(DatasetView):
    name: str = Field(min_length=1, max_length=160)


class DatasetExportCreate(DatasetView):
    columns: list[str] = Field(min_length=1, max_length=1000)


class DatasetRenameRequest(BaseModel):
    name: str = Field(min_length=1, max_length=160)


class DatasetViewPresetCreate(DatasetView):
    name: str = Field(min_length=1, max_length=160)
    columns: list[str] = Field(min_length=1, max_length=1000)
