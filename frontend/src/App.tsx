import DatasetBrowser from "./DatasetBrowser";
import DatasetCleaning from "./DatasetCleaning";
import DatasetProfile from "./DatasetProfile";
import { useEffect, useRef, useState } from "react";
import type { FormEvent, MouseEvent } from "react";
import DatasetJoin from "./DatasetJoin";
import { Activity, AlertTriangle, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ArrowUpRight, BarChart3, Clipboard, Database, Download, Eye, FileText, LayoutDashboard, Pencil, Play, Search, Sparkles, Trash2, Upload, Users, X } from "lucide-react";

type Metric = { label: string; value: string };
type Dataset = { id: string; name: string; rows: number; columns: string[]; source?: string; can_delete?: boolean; sheet_name?: string | null; table_name?: string | null; updated_at?: string };
type DatasetPreview = { id: string; name: string; columns: string[]; rows: Record<string, unknown>[]; total_rows: number };
type PostgreSQLTable = { schema: string; table: string };
type HistoryItem = { id: number; question: string; summary: string; created_at: string };
type Analysis = {
  mode?: "structured" | "ai_answer";
  analysis_id?: number;
  question?: string;
  interpreted_question?: string;
  summary: string;
  ai_answer?: string;
  ai_limitation?: string;
  metrics: Metric[];
  insights?: string[];
  chart: { title: string; unit?: string; label_heading?: string; items: { label: string; value: number }[] };
  evidence: { dataset: string; rows_scanned: number; rows_matched?: number; fields: string[]; method: string; filters?: string[] };
  steps: string[];
};
type ChartSort = "original" | "desc" | "asc";
type AlertOperator = ">" | ">=" | "<" | "<=" | "=";
type AlertResult = { triggered: { label: string; value: number }[]; matched: number; total: number };
type AlertRule = { id: number; name: string; metric_label: string; operator: AlertOperator; threshold: number; active: boolean };
type AlertTriggerRecord = { id: number; matched_count: number; matched: { label: string; value: number }[]; created_at: string };
type RecentAlertTrigger = AlertTriggerRecord & { rule_id: number; rule_name: string; analysis_id: number | null; read: boolean };
type AnalysisCapabilities = { local_rules: boolean; model_fallback_enabled: boolean; model_name: string | null; model_service_type: string | null; may_incur_cost: boolean };
type DashboardItem = {
  id: number;
  question: string;
  summary: string;
  created_at: string;
  position: number;
  metrics: Metric[];
  chart_title: string;
  chart_unit: string;
  chart_items: { label: string; value: number }[];
  chart_total: number;
  answer_preview: string | null;
};
type Dashboard = { id: number; name: string; item_count: number; items: DashboardItem[]; created_at: string; updated_at: string };
type Schedule = { id: number; name: string; dataset_id: string; question: string; interval_days: number; execution_time: string; active: boolean; next_run_at: string; last_run_at: string | null; last_error: string | null };
type ScheduleRun = { id: number; started_at: string; analysis_id: number | null; error: string | null };
type WorkspaceMember = { user_id: number; name: string; email: string; role: "owner" | "admin" | "member" };
type Workspace = {
  id: number;
  name: string;
  role: "owner" | "admin" | "member";
  members: WorkspaceMember[];
  datasets: { id: string; name: string; rows: number; shared_by: number; shared_at: string }[];
  analyses: { id: number; question: string; summary: string; created_at: string; shared_by: number; shared_by_name: string; can_unshare: boolean; comments: WorkspaceComment[] }[];
  invitations: { id: number; user_id: number; name: string; email: string; created_at: string }[];
};
type WorkspaceInvitation = { id: number; workspace_id: number; workspace_name: string; invited_by: string; created_at: string };
type WorkspaceComment = { id: number; user_id: number; author: string; body: string; created_at: string; can_delete: boolean };
const beijingDateTime = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", dateStyle: "short", timeStyle: "short" });

const demoQuestions = [
  "按品类统计销售额合计",
  "按渠道统计订单编号去重数",
  "按渠道统计销售额P95，订单日期在2026年第4季度",
  "按品类统计销售额合计前3名",
  "按渠道统计销售额占比前2名",
  "按品类计算平均销售额，仅看渠道为官网",
  "统计订单数，订单日期在2026-11，销量大于等于2",
  "按订单日期每周统计销售额合计",
  "按订单日期每月统计销售额合计",
  "按订单日期每季度统计销售额合计",
  "按订单日期每天统计订单数",
  "按订单日期每周统计销售额占比",
  "按订单日期每周统计销售额环比",
  "按订单日期每月统计销售额环比",
  "按订单日期每月统计销售额同比",
  "按订单日期每季度统计销售额同比",
  "统计订单数，渠道为官网或渠道为电商平台",
  "按品类统计销售额合计，客户分群不是核心客户",
];
const fallbackQuestions = ["统计记录数"];
const HISTORY_PAGE_SIZE = 5;

function evidenceRows(evidence: Analysis["evidence"]): [string, string][] {
  const rows: [string, string][] = [
    ["数据集 ID", evidence.dataset],
    ["扫描记录", `${evidence.rows_scanned.toLocaleString()} 行`],
  ];
  if (evidence.rows_matched !== undefined) rows.push(["筛选后记录", `${evidence.rows_matched.toLocaleString()} 行`]);
  if (evidence.filters !== undefined) rows.push(["筛选条件", evidence.filters.join(" 且 ") || "无"]);
  rows.push(["使用字段", evidence.fields.join(" · ") || "—"], ["计算方法", evidence.method]);
  return rows;
}

function dashboardBarWidth(items: DashboardItem["chart_items"], value: number): string {
  const maximum = items.reduce((current, item) => Math.max(current, Math.abs(item.value)), 1);
  return value === 0 ? "0%" : `${Math.max(3, Math.abs(value) / maximum * 100)}%`;
}

async function consoleRequest(path: string, options?: RequestInit) {
  const response = await fetch(path, { ...options, headers: {
    ...options?.headers, "InsightFlow-Action": "1",
  } });
  if (response.status === 401) window.location.replace("/login");
  return response;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character] ?? character);
}

function buildReportHtml(analysis: Analysis): string {
  if (analysis.mode === "ai_answer") {
    return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>InsightFlow AI 分析回答</title><style>@page{size:A4;margin:18mm}body{font:15px/1.8 system-ui,'Microsoft YaHei',sans-serif;max-width:900px;margin:48px auto;padding:0 24px;color:#182338}header{border-bottom:1px solid #dce2eb;padding-bottom:20px}small{color:#64748b}h1{font-size:26px;line-height:1.4}section{margin-top:24px;padding:18px;border:1px solid #e2e8f0;border-radius:10px;white-space:pre-wrap}p{overflow-wrap:anywhere}</style><body><header><small>INSIGHTFLOW · GPTCOMING AI 回答 · ${new Date().toLocaleString("zh-CN")}</small><h1>${escapeHtml(analysis.question || "业务数据分析")}</h1></header><section>${escapeHtml(analysis.ai_answer ?? "")}</section>${analysis.ai_limitation ? `<p>${escapeHtml(analysis.ai_limitation)}</p>` : ""}<p><small>数据范围：${escapeHtml(analysis.evidence.filters?.[0] ?? "未记录")}</small></p></body></html>`;
  }
  const rows = analysis.chart.items.map((item) =>
    `<tr><td>${escapeHtml(item.label)}</td><td>${item.value.toLocaleString()}</td></tr>`,
  ).join("") || '<tr><td colspan="2">暂无可绘制的数据</td></tr>';
  const metrics = analysis.metrics.map((metric) =>
    `<article><span>${escapeHtml(metric.label)}</span><strong>${escapeHtml(metric.value)}</strong></article>`,
  ).join("");
  const evidence = evidenceRows(analysis.evidence)
    .map(([label, value]) => `<li><b>${escapeHtml(label)}</b><span>${escapeHtml(value)}</span></li>`).join("");
  const steps = analysis.steps.map((step) => `<li>${escapeHtml(step)}</li>`).join("");
  const insights = (analysis.insights ?? []).map((item) => `<li>${escapeHtml(item)}</li>`).join("");
  const interpretation = analysis.interpreted_question ? `<p><small>模型整理为：${escapeHtml(analysis.interpreted_question)}</small></p>` : "";
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>InsightFlow 分析报告</title><style>@page{size:A4;margin:18mm}body{font:15px/1.7 system-ui,'Microsoft YaHei',sans-serif;max-width:960px;margin:48px auto;padding:0 24px;color:#182338}header{border-bottom:1px solid #dce2eb;padding-bottom:20px}small{color:#64748b}h1{font-size:28px;line-height:1.35;overflow-wrap:anywhere}h2{margin-top:32px;font-size:18px}.metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px}.metrics article,section{border:1px solid #e2e8f0;border-radius:10px;padding:16px}.metrics article{break-inside:avoid}.metrics span,.metrics strong{display:block}.metrics span,li b{color:#64748b}.metrics strong{font-size:22px;margin-top:8px}table{width:100%;border-collapse:collapse}thead{display:table-header-group}tr{break-inside:avoid}td,th{text-align:left;padding:10px;border-bottom:1px solid #e2e8f0;overflow-wrap:anywhere}ul,ol{padding-left:22px}section li{margin:8px 0}section li span{margin-left:14px}@media print{body{max-width:none;margin:0;padding:0}h2{break-after:avoid}section{break-inside:auto;border-color:#cbd5e1;border-radius:0}.metrics article{border-radius:0}}</style><body><header><small>INSIGHTFLOW · 分析报告 · ${new Date().toLocaleString("zh-CN")}</small><h1>${escapeHtml(analysis.question || "业务数据分析")}</h1><p>${escapeHtml(analysis.summary)}</p>${interpretation}</header><h2>核心指标</h2><div class="metrics">${metrics}</div>${insights ? `<h2>自动洞察</h2><section><ul>${insights}</ul></section>` : ""}<h2>${escapeHtml(analysis.chart.title)}</h2><section><table><thead><tr><th>${escapeHtml(analysis.chart.label_heading ?? "分组")}</th><th>${escapeHtml(analysis.chart.unit ?? "数值")}</th></tr></thead><tbody>${rows}</tbody></table></section><h2>分析依据</h2><section><ul>${evidence}</ul></section><h2>执行步骤</h2><section><ol>${steps}</ol></section></body></html>`;
}

export default function App({ onConnectionChange }: { onConnectionChange: (connected: boolean) => void }) {
  const [question, setQuestion] = useState("");
  const questionInput = useRef<HTMLTextAreaElement>(null);
  const workbookSheetInput = useRef<HTMLSelectElement>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [dashboards, setDashboards] = useState<Dashboard[]>([]);
  const [dashboardEdit, setDashboardEdit] = useState<{ id: number; name: string } | null>(null);
  const [dashboardPending, setDashboardPending] = useState<number | null>(null);
  const [dashboardError, setDashboardError] = useState("");
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [scheduleRuns, setScheduleRuns] = useState<{ scheduleId: number; items: ScheduleRun[] } | null>(null);
  const scheduleRunsRequest = useRef(0);
  const [scheduleIntervalDays, setScheduleIntervalDays] = useState(1);
  const [scheduleExecutionTime, setScheduleExecutionTime] = useState("09:00");
  const [scheduleEdit, setScheduleEdit] = useState<{ id: number; days: string; time: string } | null>(null);
  const [scheduleSaving, setScheduleSaving] = useState(false);
  const [runningScheduleId, setRunningScheduleId] = useState<number | null>(null);
  const [scheduleRunFeedback, setScheduleRunFeedback] = useState<{ id: number; message: string; error: boolean } | null>(null);
  const [scheduleEditError, setScheduleEditError] = useState("");
  const [activeHistoryId, setActiveHistoryId] = useState<number | null>(null);
  const [datasets, setDatasets] = useState<Dataset[]>([]);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [workspaceId, setWorkspaceId] = useState<number | null>(null);
  const [workspaceName, setWorkspaceName] = useState("");
  const [workspaceInviteEmail, setWorkspaceInviteEmail] = useState("");
  const [workspaceError, setWorkspaceError] = useState("");
  const [workspacePending, setWorkspacePending] = useState(false);
  const [workspaceInvitations, setWorkspaceInvitations] = useState<WorkspaceInvitation[]>([]);
  const [workspaceEditName, setWorkspaceEditName] = useState("");
  const [workspaceCommentDrafts, setWorkspaceCommentDrafts] = useState<Record<number, string>>({});
  const [workspaceOwnerTarget, setWorkspaceOwnerTarget] = useState("");
  const [expandedWorkspaceComments, setExpandedWorkspaceComments] = useState<Record<number, boolean>>({});
  const [activeConsoleSection, setActiveConsoleSection] = useState("analysis");
  const [datasetId, setDatasetId] = useState("ecommerce-orders");
  const [datasetQuery, setDatasetQuery] = useState("");
  const [datasetScope, setDatasetScope] = useState<"all" | "mine" | "shared">("all");
  const [datasetSort, setDatasetSort] = useState<"recent" | "name" | "rows">("recent");
  const [renamingDataset, setRenamingDataset] = useState<{ id: string; name: string } | null>(null);
  const [renamingDatasetPending, setRenamingDatasetPending] = useState(false);
  const [downloadingDatasetId, setDownloadingDatasetId] = useState<string | null>(null);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyQuery, setHistoryQuery] = useState("");
  const [historyPage, setHistoryPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [deletingHistoryId, setDeletingHistoryId] = useState<number | null>(null);
  const [uploading, setUploading] = useState(false);
  const [pendingWorkbook, setPendingWorkbook] = useState<File | null>(null);
  const [workbookSheets, setWorkbookSheets] = useState<string[]>([]);
  const [selectedWorkbookSheet, setSelectedWorkbookSheet] = useState("");
  const [previewTab, setPreviewTab] = useState<"data" | "quality" | "clean" | "browse">("data");
  const [savingClean, setSavingClean] = useState(false);
  const [preview, setPreview] = useState<DatasetPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [postgresHost, setPostgresHost] = useState("127.0.0.1");
  const [postgresPort, setPostgresPort] = useState("5432");
  const [postgresDatabase, setPostgresDatabase] = useState("");
  const [postgresUsername, setPostgresUsername] = useState("");
  const [postgresPassword, setPostgresPassword] = useState("");
  const [postgresTables, setPostgresTables] = useState<PostgreSQLTable[]>([]);
  const [postgresTableKey, setPostgresTableKey] = useState("");
  const [postgresLoading, setPostgresLoading] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [chartSort, setChartSort] = useState<ChartSort>("original");
  const [suggestions, setSuggestions] = useState<{ datasetId: string; questions: string[] } | null>(null);
  const [alertOperator, setAlertOperator] = useState<AlertOperator>(">");
  const [alertThreshold, setAlertThreshold] = useState("10000");
  const [alertResult, setAlertResult] = useState<AlertResult | null>(null);
  const [alertLoading, setAlertLoading] = useState(false);
  const [alertRules, setAlertRules] = useState<AlertRule[]>([]);
  const [alertRuleName, setAlertRuleName] = useState("当前指标阈值");
  const [alertTriggers, setAlertTriggers] = useState<Record<number, AlertTriggerRecord[]>>({});
  const [recentAlertTriggers, setRecentAlertTriggers] = useState<RecentAlertTrigger[]>([]);
  const [unreadAlertCount, setUnreadAlertCount] = useState(0);
  const [alertFeedError, setAlertFeedError] = useState("");
  const [markingAlertsRead, setMarkingAlertsRead] = useState(false);
  const [deletingAlertTriggerId, setDeletingAlertTriggerId] = useState<number | null>(null);
  const alertFeedRequest = useRef(0);
  const [desktopAlertsEnabled, setDesktopAlertsEnabled] = useState(false);
  const [desktopAlertPermission, setDesktopAlertPermission] = useState<NotificationPermission | "unsupported">("default");
  const knownAlertIds = useRef<Set<number> | null>(null);
  const desktopAlertsEnabledRef = useRef(false);
  const desktopAlertPermissionRef = useRef<NotificationPermission | "unsupported">("default");
  desktopAlertsEnabledRef.current = desktopAlertsEnabled;
  desktopAlertPermissionRef.current = desktopAlertPermission;
  const [analysisCapabilities, setAnalysisCapabilities] = useState<AnalysisCapabilities | null>(null);
  const [localParseFailure, setLocalParseFailure] = useState("");
  const selectedDataset = datasets.find((item) => item.id === datasetId);
  const activeWorkspace = workspaces.find((item) => item.id === workspaceId) ?? workspaces[0];
  const selectedDatasetId = selectedDataset?.id;
  const historyPageCount = Math.ceil(historyTotal / HISTORY_PAGE_SIZE);
  const currentHistoryPage = Math.min(historyPage, Math.max(historyPageCount, 1));
  const visibleHistory = history;
  const visibleDatasets = datasets
    .filter((dataset) => datasetScope === "all"
      || (datasetScope === "mine" ? Boolean(dataset.can_delete) : !dataset.can_delete))
    .filter((dataset) => {
      const query = datasetQuery.trim().toLocaleLowerCase();
      return !query || [dataset.name, dataset.sheet_name, dataset.table_name, ...dataset.columns]
        .some(value => value?.toLocaleLowerCase().includes(query));
    })
    .sort((left, right) => datasetSort === "name"
      ? left.name.localeCompare(right.name, "zh-CN")
      : datasetSort === "rows" ? right.rows - left.rows || left.name.localeCompare(right.name, "zh-CN")
        : new Date(right.updated_at ?? 0).getTime() - new Date(left.updated_at ?? 0).getTime());

  function insertField(field: string) {
    const input = questionInput.current;
    if (!input) return;
    const token = "`" + field.replace(/`/g, "``") + "`";
    const { value, selectionStart, selectionEnd, maxLength } = input;
    const updated = value.slice(0, selectionStart) + token + value.slice(selectionEnd);
    if (updated.length > maxLength) {
      setError("问题最多 500 个字符，请缩短问题后再插入字段。");
      return;
    }
    setQuestion(updated);
    setError("");
    requestAnimationFrame(() => {
      const cursor = selectionStart + token.length;
      input.focus();
      input.setSelectionRange(cursor, cursor);
    });
  }

  async function loadHistory(page = historyPage, query = historyQuery, signal?: AbortSignal) {
    const params = new URLSearchParams({
      offset: String((page - 1) * HISTORY_PAGE_SIZE),
      limit: String(HISTORY_PAGE_SIZE),
      query,
    });
    const response = await consoleRequest(`/api/analyses/search?${params}`, { signal });
    if (!response.ok) throw new Error("无法读取分析历史");
    const payload: { items: HistoryItem[]; total: number } = await response.json();
    setHistory(payload.items);
    setHistoryTotal(payload.total);
    const lastPage = Math.max(1, Math.ceil(payload.total / HISTORY_PAGE_SIZE));
    if (page > lastPage) setHistoryPage(lastPage);
  }

  async function refreshData() {
    try {
      const datasetResponse = await consoleRequest("/api/datasets");
      if (!datasetResponse.ok) throw new Error("无法读取工作区数据");
      const datasetItems: Dataset[] = await datasetResponse.json();
      setDatasets(datasetItems);
      onConnectionChange(true);
      setDatasetId((currentId) => datasetItems.some((item) => item.id === currentId)
        ? currentId
        : datasetItems[0]?.id ?? "");
    } catch {
      onConnectionChange(false);
    }
  }

  useEffect(() => { void refreshData(); }, []);

  useEffect(() => { void loadWorkspaces(); void loadWorkspaceInvitations(); }, []);

  async function loadWorkspaces() {
    try {
      const response = await consoleRequest("/api/workspaces");
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.detail ?? "读取协作空间失败，请刷新重试。");
      }
      const items: Workspace[] = await response.json();
      setWorkspaces(items);
      setWorkspaceId((current) => items.some((item) => item.id === current) ? current : items[0]?.id ?? null);
      setWorkspaceError("");
    } catch (requestError) {
      setWorkspaceError(requestError instanceof Error ? requestError.message : "读取协作空间失败，请刷新重试。");
    }
  }

  async function loadWorkspaceInvitations() {
    try {
      const response = await consoleRequest("/api/workspace-invitations");
      if (!response.ok) throw new Error("读取空间邀请失败。");
      setWorkspaceInvitations(await response.json());
    } catch (requestError) {
      setWorkspaceError(requestError instanceof Error ? requestError.message : "读取空间邀请失败。");
    }
  }

  function jumpToConsoleSection(event: MouseEvent<HTMLAnchorElement>, sectionId: string) {
    event.preventDefault();
    scrollToSection(sectionId);
  }

  function scrollToSection(sectionId: string) {
    const section = document.getElementById(sectionId);
    if (!section) {
      setWorkspaceError("协作空间区域尚未加载，请刷新控制台重试。");
      return;
    }
    setActiveConsoleSection(sectionId);
    section.classList.add("is-visible");
    window.history.pushState(null, "", `#${sectionId}`);
    section.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  }

  async function submitWorkspaceRequest(path: string, options: RequestInit, failure: string): Promise<boolean> {
    setWorkspacePending(true);
    setWorkspaceError("");
    try {
      const response = await consoleRequest(path, options);
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.detail ?? failure);
      }
      if (response.status !== 204) {
        const payload: Workspace = await response.json();
        setWorkspaces((current) => current.some((item) => item.id === payload.id)
          ? current.map((item) => item.id === payload.id ? payload : item)
          : [...current, payload]);
        setWorkspaceId(payload.id);
      } else {
        await loadWorkspaces();
      }
      return true;
    } catch (requestError) {
      setWorkspaceError(requestError instanceof Error ? requestError.message : failure);
      return false;
    } finally {
      setWorkspacePending(false);
    }
  }

  async function createWorkspace(event: FormEvent) {
    event.preventDefault();
    if (!workspaceName.trim()) return;
    const created = await submitWorkspaceRequest("/api/workspaces", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: workspaceName.trim() }),
    }, "创建协作空间失败");
    if (created) setWorkspaceName("");
  }

  async function inviteWorkspaceMember(event: FormEvent) {
    event.preventDefault();
    if (!activeWorkspace || !workspaceInviteEmail.trim()) return;
    const invited = await submitWorkspaceRequest(`/api/workspaces/${activeWorkspace.id}/invitations`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: workspaceInviteEmail.trim() }),
    }, "添加成员失败");
    if (invited) setWorkspaceInviteEmail("");
  }

  async function answerWorkspaceInvitation(invitation: WorkspaceInvitation, accept: boolean) {
    setWorkspacePending(true);
    setWorkspaceError("");
    try {
      const response = await consoleRequest(`/api/workspace-invitations/${invitation.id}${accept ? "/accept" : ""}`, {
        method: accept ? "POST" : "DELETE",
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.detail ?? "处理空间邀请失败。");
      }
      setWorkspaceInvitations((current) => current.filter((item) => item.id !== invitation.id));
      if (accept) {
        const workspace: Workspace = await response.json();
        setWorkspaces((current) => [...current.filter((item) => item.id !== workspace.id), workspace]);
        setWorkspaceId(workspace.id);
      }
    } catch (requestError) {
      setWorkspaceError(requestError instanceof Error ? requestError.message : "处理空间邀请失败。");
    } finally {
      setWorkspacePending(false);
    }
  }

  async function renameWorkspace(event: FormEvent) {
    event.preventDefault();
    if (!activeWorkspace || !workspaceEditName.trim()) return;
    const renamed = await submitWorkspaceRequest(`/api/workspaces/${activeWorkspace.id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: workspaceEditName.trim() }),
    }, "修改空间名称失败");
    if (renamed) setWorkspaceEditName("");
  }

  async function deleteOrLeaveWorkspace(leave = false) {
    if (!activeWorkspace) return;
    const action = leave ? "退出" : "删除";
    const consequence = leave ? "你将无法继续访问空间共享内容。" : "共享数据集和共享分析将解除关联。";
    if (!window.confirm(`${action}协作空间“${activeWorkspace.name}”？${consequence}`)) return;
    const removed = await submitWorkspaceRequest(`/api/workspaces/${activeWorkspace.id}${leave ? "/leave" : ""}`, { method: "DELETE" }, `${action}协作空间失败`);
    if (!removed) return;
    setWorkspaces((current) => current.filter((item) => item.id !== activeWorkspace.id));
    setWorkspaceId(null);
  }

  async function shareCurrentAnalysis() {
    if (!activeWorkspace || !analysis?.analysis_id) return;
    await submitWorkspaceRequest(`/api/workspaces/${activeWorkspace.id}/analyses`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ analysis_id: analysis.analysis_id }),
    }, "共享分析失败");
  }

  async function addWorkspaceComment(event: FormEvent, analysisId: number) {
    event.preventDefault();
    if (!activeWorkspace || !workspaceCommentDrafts[analysisId]?.trim()) return;
    const saved = await submitWorkspaceRequest(`/api/workspaces/${activeWorkspace.id}/analyses/${analysisId}/comments`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body: workspaceCommentDrafts[analysisId].trim() }),
    }, "发送评论失败");
    if (saved) setWorkspaceCommentDrafts((current) => ({ ...current, [analysisId]: "" }));
  }

  async function transferWorkspaceOwner(event: FormEvent) {
    event.preventDefault();
    if (!activeWorkspace || !workspaceOwnerTarget) return;
    if (!window.confirm("转移所有权后，你将成为管理员，目标成员将成为空间所有者。继续吗？")) return;
    const transferred = await submitWorkspaceRequest(`/api/workspaces/${activeWorkspace.id}/owner`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: Number(workspaceOwnerTarget) }),
    }, "转移所有权失败");
    if (transferred) setWorkspaceOwnerTarget("");
  }

  async function loadDashboards() {
    const response = await consoleRequest("/api/dashboards");
    if (response.ok) setDashboards(await response.json());
  }

  useEffect(() => { void loadDashboards(); }, []);

  async function loadSchedules() {
    const response = await consoleRequest("/api/schedules");
    if (response.ok) setSchedules(await response.json());
  }

  useEffect(() => { void loadSchedules(); }, []);

  async function loadScheduleRuns(scheduleId: number) {
    const request = ++scheduleRunsRequest.current;
    setScheduleRuns(null);
    try {
      const response = await consoleRequest(`/api/schedules/${scheduleId}/runs`);
      if (!response.ok) throw new Error("读取运行记录失败，请重试。");
      const items: ScheduleRun[] = await response.json();
      if (request === scheduleRunsRequest.current) setScheduleRuns({ scheduleId, items });
    } catch {
      if (request === scheduleRunsRequest.current) setError("读取运行记录失败，请重试。");
    }
  }

  async function runScheduleNow(id: number) {
    if (runningScheduleId !== null || scheduleSaving) return;
    setRunningScheduleId(id);
    setScheduleRunFeedback(null);
    try {
      const response = await consoleRequest(`/api/schedules/${id}/runs`, { method: "POST" });
      const payload = await response.json();
      if (!response.ok) throw new Error(typeof payload.detail === "string" ? payload.detail : "立即运行请求失败");
      const { schedule, run }: { schedule: Schedule; run: ScheduleRun } = payload;
      setSchedules((current) => current.map((item) => item.id === id ? schedule : item));
      setScheduleRunFeedback({
        id,
        message: run.error ? `立即运行失败：${run.error}` : "立即运行完成，分析已保存。",
        error: Boolean(run.error),
      });
      void loadScheduleRuns(id);
      if (run.analysis_id !== null) {
        void loadHistory().catch(() => undefined);
        void loadRecentAlertTriggers();
      }
    } catch (runError) {
      setScheduleRunFeedback({ id, message: runError instanceof Error ? runError.message : "立即运行请求失败", error: true });
    } finally {
      setRunningScheduleId(null);
    }
  }

  async function createSchedule() {
    if (!question.trim() || !selectedDataset) { setError("请先填写问题并选择数据集。"); return; }
    const name = window.prompt("定时分析名称", question.trim().slice(0, 80))?.trim();
    if (!name) return;
    const response = await consoleRequest("/api/schedules", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, dataset_id: datasetId, question: question.trim(), interval_days: scheduleIntervalDays, execution_time: scheduleExecutionTime }),
    });
    const payload = await response.json();
    if (!response.ok) { setError(payload.detail ?? "创建定时分析失败"); return; }
    setSchedules((current) => [payload, ...current]);
  }

  async function setScheduleActive(schedule: Schedule, active: boolean) {
    const response = await consoleRequest(`/api/schedules/${schedule.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active }),
    });
    const payload = await response.json();
    if (!response.ok) { setError(payload.detail ?? "更新定时分析失败"); return; }
    setSchedules((current) => current.map((item) => item.id === schedule.id ? payload : item));
  }

  async function deleteSchedule(schedule: Schedule) {
    if (!window.confirm(`删除定时分析“${schedule.name}”？`)) return;
    const response = await consoleRequest(`/api/schedules/${schedule.id}`, { method: "DELETE" });
    if (!response.ok) { setError("删除定时分析失败"); return; }
    setSchedules((current) => current.filter((item) => item.id !== schedule.id));
    if (scheduleEdit?.id === schedule.id) setScheduleEdit(null);
    scheduleRunsRequest.current += 1;
    setScheduleRuns((current) => current?.scheduleId === schedule.id ? null : current);
  }

  async function saveScheduleTiming() {
    if (!scheduleEdit || scheduleSaving) return;
    const { id, days, time } = scheduleEdit;
    setScheduleSaving(true);
    setScheduleEditError("");
    try {
      const response = await consoleRequest(`/api/schedules/${id}/timing`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ interval_days: Number(days), execution_time: time }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(typeof payload.detail === "string" ? payload.detail : "请检查运行周期和运行时间");
      setSchedules((current) => current.map((item) => item.id === id ? payload : item));
      setScheduleEdit(null);
    } catch (timingError) {
      setScheduleEditError(timingError instanceof Error ? timingError.message : "保存运行时间失败");
    } finally {
      setScheduleSaving(false);
    }
  }

  function currentAnalysisId() {
    return activeHistoryId ?? analysis?.analysis_id ?? null;
  }

  async function createDashboardFromCurrent() {
    const analysisId = currentAnalysisId();
    if (!analysisId) {
      setError("当前分析尚未保存到分析记忆，无法加入仪表盘。");
      return;
    }
    const name = window.prompt("仪表盘名称", "业务分析仪表盘")?.trim();
    if (!name) return;
    const response = await consoleRequest("/api/dashboards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, analysis_id: analysisId }),
    });
    const payload = await response.json();
    if (!response.ok) { setError(payload.detail ?? "创建仪表盘失败"); return; }
    setDashboards((current) => [payload, ...current]);
  }

  async function addCurrentAnalysisToDashboard(dashboard: Dashboard) {
    const analysisId = currentAnalysisId();
    if (!analysisId) { setError("当前分析尚未保存到分析记忆，无法加入仪表盘。"); return; }
    const response = await consoleRequest(`/api/dashboards/${dashboard.id}/analyses`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ analysis_id: analysisId }),
    });
    const payload = await response.json();
    if (!response.ok) { setError(payload.detail ?? "加入仪表盘失败"); return; }
    setDashboards((current) => current.map((item) => item.id === dashboard.id ? payload : item));
  }

  async function removeDashboardAnalysis(dashboard: Dashboard, analysisId: number) {
    const response = await consoleRequest(`/api/dashboards/${dashboard.id}/analyses/${analysisId}`, { method: "DELETE" });
    if (!response.ok) { setError("移除仪表盘分析失败"); return; }
    setDashboards((current) => current.map((item) => item.id === dashboard.id
      ? { ...item, items: item.items.filter((entry) => entry.id !== analysisId), item_count: item.item_count - 1 }
      : item));
  }

  async function deleteDashboard(dashboard: Dashboard) {
    if (!window.confirm(`删除仪表盘“${dashboard.name}”？分析记忆不会删除。`)) return;
    const response = await consoleRequest(`/api/dashboards/${dashboard.id}`, { method: "DELETE" });
    if (!response.ok) { setError("删除仪表盘失败"); return; }
    setDashboards((current) => current.filter((item) => item.id !== dashboard.id));
  }

  async function updateDashboard(dashboardId: number, change: { name: string } | { analysisId: number; direction: "up" | "down" }) {
    if (dashboardPending !== null) return;
    const base = `/api/dashboards/${dashboardId}`;
    const renaming = "name" in change;
    setDashboardPending(dashboardId);
    setDashboardError("");
    try {
      const response = await consoleRequest(renaming ? base : `${base}/analyses/${change.analysisId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(renaming ? { name: change.name.trim() } : { direction: change.direction }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(typeof payload.detail === "string" ? payload.detail : "更新仪表盘失败");
      setDashboards((current) => current.map((item) => item.id === dashboardId ? payload : item));
      if (renaming) setDashboardEdit(null);
    } catch (updateError) {
      setDashboardError(updateError instanceof Error ? updateError.message : "更新仪表盘失败");
    } finally {
      setDashboardPending(null);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void loadHistory(historyPage, historyQuery, controller.signal).catch(() => {
      if (!controller.signal.aborted) setError("无法读取分析历史，请稍后重试。");
    });
    return () => controller.abort();
  }, [historyPage, historyQuery]);

  useEffect(() => {
    if (!selectedDatasetId || selectedDatasetId === "ecommerce-orders") return;
    const controller = new AbortController();
    async function loadQuestions(id: string) {
      try {
        const response = await consoleRequest(`/api/datasets/${encodeURIComponent(id)}/questions`, {
          signal: controller.signal,
        });
        if (!response.ok) return;
        const questions: string[] = await response.json();
        if (!controller.signal.aborted && questions.length) setSuggestions({ datasetId: id, questions });
      } catch {
        // Keep the record-count example available when suggestions cannot load.
      }
    }
    void loadQuestions(selectedDatasetId);
    return () => controller.abort();
  }, [selectedDatasetId]);

  useEffect(() => {
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const root = window.document.documentElement;
    const updateProgress = () => {
      const scrollableHeight = root.scrollHeight - window.innerHeight;
      const progress = scrollableHeight > 0 ? window.scrollY / scrollableHeight : 0;
      root.style.setProperty("--scroll-progress", `${progress * 100}%`);
    };
    updateProgress();
    window.addEventListener("scroll", updateProgress, { passive: true });

    if (reduceMotion || !("IntersectionObserver" in window)) {
      window.document.querySelectorAll(".reveal").forEach((element) => element.classList.add("is-visible"));
      return () => window.removeEventListener("scroll", updateProgress);
    }

    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-visible");
          observer.unobserve(entry.target);
        }
      });
    }, { threshold: 0.12, rootMargin: "0px 0px -36px 0px" });
    window.document.querySelectorAll(".reveal").forEach((element) => observer.observe(element));

    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", updateProgress);
    };
  }, [datasets.length, Boolean(analysis)]);

  async function runAnalysis(prompt = question, sourceId = datasetId) {
    setLoading(true);
    setError("");
    setLocalParseFailure("");
    try {
      const response = await consoleRequest("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: prompt.trim(), dataset_id: sourceId }),
      });
      const payload = await response.json();
      if (!response.ok) {
        if (response.status === 422 && analysisCapabilities?.model_fallback_enabled) {
          setLocalParseFailure(typeof payload.detail === "string" ? payload.detail : "本地规则暂时无法解析这个问题。");
          return;
        }
        throw new Error(typeof payload.detail === "string" ? payload.detail : "分析请求失败");
      }
      await acceptAnalysis(payload);
      await loadRecentAlertTriggers();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "分析请求失败");
    } finally {
      setLoading(false);
    }
  }

  async function acceptAnalysis(payload: Analysis) {
      setAnalysis(payload);
      setActiveHistoryId(payload.analysis_id ?? null);
      window.requestAnimationFrame(() => document.getElementById("results")?.scrollIntoView({ behavior: "smooth", block: "start" }));
      setLocalParseFailure("");
      setHistoryPage(1);
      await refreshData();
      await loadHistory(1, historyQuery);
  }

  async function runAiFallback() {
    if (!localParseFailure || !analysisCapabilities?.model_fallback_enabled) return;
    setLoading(true);
    setError("");
    try {
      const response = await consoleRequest("/api/analyze/ai-fallback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: question.trim(), dataset_id: datasetId }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(typeof payload.detail === "string" ? payload.detail : "AI 分析请求失败");
      await acceptAnalysis(payload);
      await loadRecentAlertTriggers();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "AI 分析请求失败");
    } finally {
      setLoading(false);
    }
  }

  async function uploadCsv(file?: File) {
    if (!file) return;
    setUploading(true);
    setError("");
    try {
      let selection = "";
      const suffix = file.name.toLowerCase().split(".").pop();
      const hasSelectableTables = ["xlsx", "db", "sqlite", "sqlite3"].includes(suffix ?? "");
      if (hasSelectableTables) {
        const tableBody = new FormData();
        tableBody.append("file", file);
        const sheetResponse = await consoleRequest("/api/datasets/sheets", { method: "POST", body: tableBody });
        const sheetPayload = await sheetResponse.json();
        if (!sheetResponse.ok) throw new Error(sheetPayload.detail ?? "无法读取文件中的工作表或数据表");
        const tables = Array.isArray(sheetPayload.tables) ? sheetPayload.tables as string[] : [];
        if (!tables.length) throw new Error(suffix === "xlsx" ? "Excel 文件中没有可读取的工作表" : "SQLite 文件中没有可读取的数据表");
        if (tables.length > 1) {
          setPendingWorkbook(file);
          setWorkbookSheets(tables);
          setSelectedWorkbookSheet(tables[0]);
          return;
        }
        selection = tables[0];
      }
      await uploadFile(file, selection);
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : "上传失败");
    } finally {
      setUploading(false);
    }
  }

  async function uploadFile(file: File, tableName = "") {
    setUploading(true);
    setError("");
    try {
      const body = new FormData();
      body.append("file", file);
      if (tableName && file.name.toLowerCase().endsWith(".xlsx")) body.append("sheet_name", tableName);
      if (tableName && /\.(?:db|sqlite|sqlite3)$/i.test(file.name)) body.append("table_name", tableName);
      const response = await consoleRequest("/api/datasets/upload", { method: "POST", body });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail ?? "上传失败");
      setDatasetId(payload.id);
      await refreshData();
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : "上传失败");
    } finally {
      setUploading(false);
    }
  }

  async function confirmWorkbookSheet() {
    if (!pendingWorkbook || !workbookSheets.includes(selectedWorkbookSheet) || uploading) return;
    const file = pendingWorkbook;
    const table = selectedWorkbookSheet;
    setPendingWorkbook(null);
    setWorkbookSheets([]);
    await uploadFile(file, table);
  }

  useEffect(() => {
    if (pendingWorkbook) workbookSheetInput.current?.focus();
  }, [pendingWorkbook]);

  function postgresRequestBody() {
    return {
      host: postgresHost.trim(),
      port: Number(postgresPort),
      database: postgresDatabase.trim(),
      username: postgresUsername.trim(),
      password: postgresPassword,
    };
  }

  async function loadPostgresTables() {
    setError("");
    setPostgresLoading(true);
    try {
      const response = await consoleRequest("/api/datasets/postgres/tables", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(postgresRequestBody()),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail ?? "读取 PostgreSQL 数据表失败");
      setPostgresTables(payload);
      setPostgresTableKey(payload[0] ? `${payload[0].schema}.${payload[0].table}` : "");
      if (!payload.length) setError("连接成功，但当前账号没有可读取的业务数据表。");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "读取 PostgreSQL 数据表失败");
    } finally {
      setPostgresLoading(false);
    }
  }

  async function importPostgresTable() {
    const selectedTable = postgresTables.find((item) => `${item.schema}.${item.table}` === postgresTableKey);
    if (!selectedTable) return;
    if (!window.confirm(`将只读读取 ${selectedTable.schema}.${selectedTable.table} 并在 InsightFlow 保存 CSV 快照。最多导入 50,000 行或 25 MB。继续吗？`)) return;
    setError("");
    setPostgresLoading(true);
    try {
      const response = await consoleRequest("/api/datasets/postgres/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...postgresRequestBody(), schema_name: selectedTable.schema, table_name: selectedTable.table }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail ?? "导入 PostgreSQL 快照失败");
      setDatasetId(payload.id);
      setPostgresPassword("");
      setPostgresTables([]);
      setPostgresTableKey("");
      await refreshData();
    } catch (importError) {
      setError(importError instanceof Error ? importError.message : "导入 PostgreSQL 快照失败");
    } finally {
      setPostgresLoading(false);
    }
  }

  async function previewDataset(dataset: Dataset) {
    setPreviewing(true);
    setError("");
    try {
      const response = await consoleRequest(`/api/datasets/${dataset.id}/preview`);
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail ?? "无法预览数据集");
      setPreviewTab("data");
      setPreview({ ...payload, id: dataset.id });
    } catch (previewError) {
      setError(previewError instanceof Error ? previewError.message : "无法预览数据集");
    } finally {
      setPreviewing(false);
    }
  }

  async function deleteDataset(dataset: Dataset) {
    if (!window.confirm(`删除数据集“${dataset.name}”？正在使用它的定时计划需要先修改或删除。此操作不可撤销。`)) return;
    setError("");
    try {
      const response = await consoleRequest(`/api/datasets/${dataset.id}`, { method: "DELETE" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail ?? "删除失败");
      await refreshData();
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "删除失败");
    }
  }

  async function renameDataset(dataset: Dataset) {
    if (!renamingDataset || renamingDataset.id !== dataset.id || renamingDatasetPending) return;
    const name = renamingDataset.name.trim();
    if (!name) { setError("数据集名称不能为空。"); return; }
    setRenamingDatasetPending(true); setError("");
    try {
      const response = await consoleRequest(`/api/datasets/${encodeURIComponent(dataset.id)}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail ?? "重命名数据集失败");
      setDatasets(current => current.map(item => item.id === dataset.id ? { ...item, name: payload.name } : item));
      setRenamingDataset(null);
      if (preview?.id === dataset.id) setPreview(current => current ? { ...current, name: payload.name } : current);
      setError("");
    } catch (renameError) {
      setError(renameError instanceof Error ? renameError.message : "重命名数据集失败");
    } finally { setRenamingDatasetPending(false); }
  }

  async function downloadDatasetCsv(dataset: Dataset) {
    if (downloadingDatasetId !== null) return;
    setDownloadingDatasetId(dataset.id); setError("");
    try {
      const response = await consoleRequest(`/api/datasets/${encodeURIComponent(dataset.id)}/download.csv`);
      if (!response.ok) {
        const payload = await response.json();
        throw new Error(payload.detail ?? "下载数据集失败");
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url; link.download = `${dataset.name.replace(/[\\/:*?"<>|]/g, "_")}.csv`;
      document.body.appendChild(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (downloadError) {
      setError(downloadError instanceof Error ? downloadError.message : "下载数据集失败");
    } finally { setDownloadingDatasetId(null); }
  }

  async function openAnalysis(item: { id: number }, scrollToResult = false) {
    setError("");
    try {
      const response = await consoleRequest(`/api/analyses/${item.id}`);
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail ?? "无法打开分析记录");
      payload.analysis_id = item.id;
      setAnalysis(payload);
      setActiveHistoryId(item.id);
      window.requestAnimationFrame(() => document.getElementById("results")?.scrollIntoView({ behavior: "smooth", block: scrollToResult ? "start" : "nearest" }));
      if (datasets.some((dataset) => dataset.id === payload.evidence?.dataset)) setDatasetId(payload.evidence.dataset);
    } catch (historyError) {
      setError(historyError instanceof Error ? historyError.message : "无法打开分析记录");
    }
  }

  async function deleteAnalysis(item: HistoryItem) {
    if (!window.confirm(`删除这条分析记忆？“${item.question}”`)) return;
    setDeletingHistoryId(item.id);
    setError("");
    try {
      const response = await consoleRequest(`/api/analyses/${item.id}`, { method: "DELETE" });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.detail ?? "删除分析记录失败");
      }
      setHistory((current) => current.filter((historyItem) => historyItem.id !== item.id));
      setHistoryTotal((current) => Math.max(0, current - 1));
      await loadHistory(historyPage, historyQuery);
      await loadRecentAlertTriggers();
      if (scheduleRuns) setScheduleRuns((current) => current && ({
        ...current,
        items: current.items.map((run) => run.analysis_id === item.id ? { ...run, analysis_id: null } : run),
      }));
      if (activeHistoryId === item.id) {
        setAnalysis(null);
        setActiveHistoryId(null);
      }
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "删除分析记录失败");
    } finally {
      setDeletingHistoryId(null);
    }
  }

  function exportReport() {
    if (!analysis) return;
    const url = URL.createObjectURL(new Blob([buildReportHtml(analysis)], { type: "text/html;charset=utf-8" }));
    const link = window.document.createElement("a");
    link.href = url;
    link.download = "insightflow-analysis-report.html";
    link.click();
    URL.revokeObjectURL(url);
  }

  function exportPdf() {
    if (!analysis) return;
    const printWindow = window.open("", "_blank");
    if (!printWindow) {
      setError("浏览器阻止了报告窗口，请允许弹出窗口后重试。");
      return;
    }
    printWindow.document.open();
    printWindow.document.write(buildReportHtml(analysis));
    printWindow.document.close();
    window.setTimeout(() => {
      if (printWindow.closed) return;
      printWindow.focus();
      printWindow.print();
    }, 350);
  }

  function exportCsv() {
    if (!analysis) return;
    const heading = analysis.chart.label_heading ?? "分组";
    const valueHeading = analysis.chart.unit ?? "数值";
    const csvCell = (value: string | number) => `"${String(value).replace(/"/g, '""')}"`;
    const lines = [
      [heading, valueHeading],
      ...sortedItems.map((item) => [item.label, item.value.toLocaleString("zh-CN")]),
    ].map((row) => row.map(csvCell).join(","));
    const url = URL.createObjectURL(new Blob([`\ufeff${lines.join("\r\n")}\r\n`], { type: "text/csv;charset=utf-8" }));
    const link = window.document.createElement("a");
    link.href = url;
    link.download = "insightflow-analysis.csv";
    link.click();
    URL.revokeObjectURL(url);
  }

  function exportJson() {
    if (!analysis) return;
    const payload = JSON.stringify(analysis, null, 2);
    const url = URL.createObjectURL(new Blob([payload], { type: "application/json;charset=utf-8" }));
    const link = window.document.createElement("a");
    link.href = url;
    link.download = "insightflow-analysis.json";
    link.click();
    URL.revokeObjectURL(url);
  }

  async function copyAnalysisSummary() {
    if (!analysis) return;
    const lines = [analysis.question || "业务数据分析", analysis.ai_answer ?? analysis.summary, ...analysis.metrics.map((metric) => `${metric.label}：${metric.value}`)];
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError("复制失败，请检查浏览器剪贴板权限。");
    }
  }

  async function evaluateAlert() {
    if (!analysis || !Number.isFinite(Number(alertThreshold))) return;
    setAlertLoading(true);
    setError("");
    try {
      const response = await consoleRequest("/api/alerts/evaluate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: analysis.chart.items, operator: alertOperator, threshold: Number(alertThreshold) }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail ?? "告警评估失败");
      setAlertResult(payload);
      window.localStorage.setItem("insightflow-alert-config", JSON.stringify({ operator: alertOperator, threshold: alertThreshold }));
    } catch (alertError) {
      setError(alertError instanceof Error ? alertError.message : "告警评估失败");
    } finally {
      setAlertLoading(false);
    }
  }

  useEffect(() => {
    if (!("Notification" in window)) {
      setDesktopAlertPermission("unsupported");
      return;
    }
    setDesktopAlertPermission(Notification.permission);
    setDesktopAlertsEnabled(window.localStorage.getItem("insightflow-desktop-alerts") === "enabled");
  }, []);

  useEffect(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem("insightflow-alert-config") ?? "null") as { operator?: AlertOperator; threshold?: string } | null;
      if (saved?.operator) setAlertOperator(saved.operator);
      if (saved?.threshold) setAlertThreshold(saved.threshold);
    } catch {
      // Ignore malformed local preferences and keep the defaults.
    }
  }, []);

  useEffect(() => {
    void consoleRequest("/api/alerts/rules").then(async (response) => {
      if (response.ok) setAlertRules(await response.json());
    }).catch(() => undefined);
    void consoleRequest("/api/analysis/capabilities").then(async (response) => {
      if (response.ok) setAnalysisCapabilities(await response.json());
    }).catch(() => undefined);
    const controller = new AbortController();
    function refreshAlerts() {
      void loadRecentAlertTriggers(controller.signal);
    }
    refreshAlerts();
    const timer = window.setInterval(refreshAlerts, 30_000);
    document.addEventListener("visibilitychange", refreshAlerts);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshAlerts);
    };
  }, []);

  async function loadRecentAlertTriggers(signal?: AbortSignal) {
    const request = ++alertFeedRequest.current;
    try {
      const [feed, count] = await Promise.all([
        consoleRequest("/api/alerts/triggers/recent", { signal }),
        consoleRequest("/api/alerts/triggers/unread-count", { signal }),
      ]);
      if (!feed.ok || !count.ok) throw new Error();
      const [items, totals] = await Promise.all([feed.json(), count.json()]);
      if (request !== alertFeedRequest.current || signal?.aborted) return;
      const currentIds = new Set<number>(items.map((item: RecentAlertTrigger) => item.id));
      const previousIds = knownAlertIds.current;
      if (previousIds && desktopAlertsEnabledRef.current && desktopAlertPermissionRef.current === "granted" && document.visibilityState !== "visible") {
        const fresh = (items as RecentAlertTrigger[]).filter((item) => !item.read && !previousIds.has(item.id));
        fresh.forEach((item) => {
          const details = item.matched.slice(0, 3).map((match) => `${match.label} ${match.value.toLocaleString("zh-CN")}`).join("、");
          const notice = new Notification(`指标告警：${item.rule_name}`, {
            body: `${item.matched_count} 个分组触发${details ? ` · ${details}` : ""}`,
            tag: `insightflow-alert-${item.id}`,
          });
          notice.onclick = () => {
            window.focus();
            document.getElementById("alerts")?.scrollIntoView({ behavior: "smooth" });
            if (item.analysis_id !== null) void openAnalysis({ id: item.analysis_id }, true);
            notice.close();
          };
        });
      }
      knownAlertIds.current = currentIds;
      setRecentAlertTriggers(items);
      setUnreadAlertCount(totals.count);
      setAlertFeedError("");
    } catch {
      if (request === alertFeedRequest.current && !signal?.aborted) setAlertFeedError("读取告警失败，请刷新重试。");
    }
  }

  async function toggleDesktopAlerts() {
    if (!("Notification" in window)) return;
    let permission = Notification.permission;
    if (permission === "default") permission = await Notification.requestPermission();
    setDesktopAlertPermission(permission);
    const enabled = permission === "granted" && !desktopAlertsEnabled;
    setDesktopAlertsEnabled(enabled);
    window.localStorage.setItem("insightflow-desktop-alerts", enabled ? "enabled" : "disabled");
  }

  async function markAlertsRead(triggerId?: number) {
    setMarkingAlertsRead(true);
    setAlertFeedError("");
    try {
      const path = triggerId === undefined ? "/api/alerts/triggers/read" : `/api/alerts/triggers/${triggerId}/read`;
      const response = await consoleRequest(path, { method: "PATCH" });
      if (!response.ok) throw new Error();
      await loadRecentAlertTriggers();
    } catch {
      setAlertFeedError("保存已读状态失败，请重试。");
    } finally {
      setMarkingAlertsRead(false);
    }
  }

  async function removeAlertTrigger(trigger: RecentAlertTrigger) {
    if (deletingAlertTriggerId !== null || !window.confirm(`确定删除“${trigger.rule_name}”的这条触发记录吗？删除后无法恢复。`)) return;
    setDeletingAlertTriggerId(trigger.id);
    setAlertFeedError("");
    try {
      const response = await consoleRequest(`/api/alerts/triggers/${trigger.id}`, { method: "DELETE" });
      if (!response.ok && response.status !== 404) throw new Error();
      // 使先前的轮询结果失效，防止已删除记录再次出现在列表中。
      ++alertFeedRequest.current;
      setRecentAlertTriggers(current => current.filter(item => item.id !== trigger.id));
      setAlertTriggers(current => current[trigger.rule_id] ? {
        ...current,
        [trigger.rule_id]: current[trigger.rule_id].filter(item => item.id !== trigger.id),
      } : current);
      await loadRecentAlertTriggers();
    } catch {
      setAlertFeedError("删除告警记录失败，请重试。");
    } finally {
      setDeletingAlertTriggerId(null);
    }
  }

  async function saveAlertRule() {
    if (!analysis || !alertRuleName.trim() || !Number.isFinite(Number(alertThreshold))) return;
    const response = await consoleRequest("/api/alerts/rules", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: alertRuleName.trim(), metric_label: analysis.chart.unit ?? "数值", operator: alertOperator, threshold: Number(alertThreshold) }) });
    const payload = await response.json();
    if (!response.ok) { setError(payload.detail ?? "保存告警规则失败"); return; }
    setAlertRules((current) => [payload, ...current]);
  }

  async function checkSavedRule(rule: AlertRule) {
    if (!analysis) return;
    setAlertOperator(rule.operator);
    setAlertThreshold(String(rule.threshold));
    const response = await consoleRequest(`/api/alerts/rules/${rule.id}/check`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ items: [], analysis_id: analysis.analysis_id ?? activeHistoryId }) });
    const payload = await response.json();
    if (!response.ok) { setError(payload.detail ?? "检查告警规则失败"); return; }
    setAlertResult(payload);
    document.getElementById("alerts")?.scrollIntoView();
    await loadRecentAlertTriggers();
  }

  async function removeAlertRule(rule: AlertRule) {
    const response = await consoleRequest(`/api/alerts/rules/${rule.id}`, { method: "DELETE" });
    if (!response.ok) { setError("删除告警规则失败"); return; }
    setAlertRules((current) => current.filter((item) => item.id !== rule.id));
    setAlertTriggers((current) => { const next = { ...current }; delete next[rule.id]; return next; });
    await loadRecentAlertTriggers();
  }

  async function setAlertRuleActive(rule: AlertRule, active: boolean) {
    const response = await consoleRequest(`/api/alerts/rules/${rule.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active }),
    });
    const payload = await response.json();
    if (!response.ok) { setError(payload.detail ?? "更新告警状态失败"); return; }
    setAlertRules((current) => current.map((item) => item.id === rule.id ? payload : item));
  }

  async function loadAlertTriggers(rule: AlertRule) {
    const response = await consoleRequest(`/api/alerts/rules/${rule.id}/triggers`);
    const payload = await response.json();
    if (!response.ok) { setError(payload.detail ?? "读取告警触发记录失败"); return; }
    setAlertTriggers((current) => ({ ...current, [rule.id]: payload }));
  }

  const sortedItems = analysis ? [...analysis.chart.items].sort((left, right) => {
    if (chartSort === "original") return 0;
    return chartSort === "desc" ? right.value - left.value : left.value - right.value;
  }) : [];
  const maxValue = sortedItems.reduce((max, item) => Math.max(max, Math.abs(item.value)), 0) || 1;
  const examples = datasetId === "ecommerce-orders" ? demoQuestions
    : suggestions?.datasetId === datasetId ? suggestions.questions : fallbackQuestions;

  return <div className="shell">
    <div className="scroll-progress" aria-hidden="true"><span /></div>
    <aside className="sidebar">
      <nav aria-label="主导航">
        <a className={activeConsoleSection === "analysis" ? "active" : ""} href="#analysis" onClick={(event) => jumpToConsoleSection(event, "analysis")}><BarChart3 size={18} />分析工作台<ArrowUpRight size={14} /></a>
        <a className={activeConsoleSection === "datasets" ? "active" : ""} href="#datasets" onClick={(event) => jumpToConsoleSection(event, "datasets")}><Database size={18} />数据源</a>
        <a className={activeConsoleSection === "workspaces" ? "active" : ""} href="#workspaces" onClick={(event) => jumpToConsoleSection(event, "workspaces")}><Users size={18} />协作空间{workspaceInvitations.length > 0 && <span className="nav-alert-count">{workspaceInvitations.length}</span>}</a>
        <a className={activeConsoleSection === "dashboards" ? "active" : ""} href="#dashboards" onClick={(event) => jumpToConsoleSection(event, "dashboards")}><LayoutDashboard size={18} />分析仪表盘</a>
        <a className={activeConsoleSection === "schedules" ? "active" : ""} href="#schedules" onClick={(event) => jumpToConsoleSection(event, "schedules")}><Activity size={18} />定时分析</a>
        <a className={activeConsoleSection === "alerts" ? "active" : ""} href="#alerts" onClick={(event) => jumpToConsoleSection(event, "alerts")}><AlertTriangle size={18} />告警中心{unreadAlertCount > 0 && <span className="nav-alert-count">{unreadAlertCount}</span>}</a>
        <a className={activeConsoleSection === "history" ? "active" : ""} href="#history" onClick={(event) => jumpToConsoleSection(event, "history")}><FileText size={18} />分析历史</a>
      </nav>
      <section className="sidebar-note" aria-label="InsightFlow 分析流程">
        <span className="sidebar-note-icon"><Sparkles size={16} /></span>
        <div><strong>让数据结论有据可查</strong><p>导入业务数据，用自然语言分析指标，并随时回看依据与历史结果。</p></div>
        <span className="sidebar-note-detail">数据 · 分析 · 决策</span>
      </section>

    </aside>
    <main className="main">
      <header className="hero-header reveal" id="top">
        <h1>个人控制台</h1>
        <div className="header-actions"><button className="outline-button" onClick={exportCsv} disabled={!analysis || analysis.mode === "ai_answer"}>导出 CSV <FileText size={16} /></button><button className="outline-button" onClick={exportJson} disabled={!analysis}>导出 JSON <Download size={16} /></button><button className="outline-button" onClick={exportReport} disabled={!analysis}>导出 HTML <ArrowUpRight size={16} /></button><button className="outline-button" onClick={exportPdf} disabled={!analysis} title="在打印窗口中选择另存为 PDF">导出 PDF <FileText size={16} /></button></div>
      </header>
      <section className="analysis-workspace reveal" id="analysis">
      <div className="query-card">
        <div className="query-title-row"><label className="query-label" htmlFor="question"><span className="spark"><Sparkles size={16} /></span>分析问题</label><span className="query-shortcut">Ctrl/⌘ + Enter 运行</span></div>
        <textarea id="question" ref={questionInput} maxLength={500} value={question} placeholder={examples[0]} onChange={(event) => setQuestion(event.target.value)} onKeyDown={(event) => {
          if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !loading && question.trim().length >= 2 && selectedDataset) {
            event.preventDefault();
            void runAnalysis();
          }
        }} />
        {selectedDataset && <div className="query-fields" role="group" aria-label="当前数据集字段">
          <span>可直接输入问题，或点击插入字段</span>
          {selectedDataset.columns.map((column) => <button type="button" key={column} onClick={() => insertField(String(column))}>
            {column}
          </button>)}
        </div>}
        {selectedDataset && <div className="query-examples" role="group" aria-label="示例问题">
          {examples.map((example) => <button type="button" key={example} onClick={() => { setQuestion(example); setError(""); }}>{example}</button>)}
        </div>}
        <p className="analysis-mode">{analysisCapabilities?.model_fallback_enabled
          ? `先由本地规则分析。无法解析时会询问你是否调用已配置的 AI 服务（${analysisCapabilities.model_service_type}，模型：${analysisCapabilities.model_name}）。`
          : "使用本地规则分析。问题无法识别时，请参考示例或点击字段插入后重试。"}</p>
        <div className="query-footer">
          <div className="dataset-controls">
            <select aria-label="选择数据集" value={datasetId} onChange={(event) => setDatasetId(event.target.value)}>
              {datasets.map((dataset) => <option key={dataset.id} value={dataset.id}>{dataset.name} · {dataset.rows} 行</option>)}
            </select>
            <label className="upload-button"><Upload size={14} />{uploading ? "上传中…" : "导入数据"}<input type="file" accept=".csv,.xlsx,.db,.sqlite,.sqlite3,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/x-sqlite3" disabled={uploading} onChange={(event) => { void uploadCsv(event.target.files?.[0]); event.currentTarget.value = ""; }} /></label>
          </div>
          <button className="primary-button" onClick={() => void runAnalysis()} disabled={loading || question.trim().length < 2 || !selectedDataset}>{loading ? "分析中…" : <>开始分析 <Play size={15} fill="currentColor" /></>}</button>
        </div>
        {error && <p className="error-message" role="alert">{error}</p>}
        {localParseFailure && <div className="ai-consent" role="status"><strong>本地暂时无法解析这个问题</strong><p>{localParseFailure}</p><p>确认后将调用 {analysisCapabilities?.model_service_type}（模型：{analysisCapabilities?.model_name}），可能产生费用。将发送问题及数据集“{selectedDataset?.name}”（{selectedDataset?.rows.toLocaleString()} 行）的字段和数据内容，数据内容最多约 25,000 个字符。较大数据集只发送前段记录，回答会标明范围。请确认数据不含不应外传的信息。</p><div><button className="primary-button" type="button" onClick={() => { void runAiFallback(); }} disabled={loading}>{loading ? "AI 分析中…" : "确认发送数据并调用 AI"}</button><button className="outline-button" type="button" onClick={() => setLocalParseFailure("")} disabled={loading}>暂不调用</button></div></div>}
      </div>
      {analysis && <div className="analysis-result-heading" id="results">
        <p className="eyebrow">ANALYSIS RESULT</p>
        <h2>分析结果</h2>
      </div>}
      {analysis?.mode === "ai_answer" && <>
        <section className="panel content-grid ai-answer-grid">
          <article className="panel ai-answer-panel">
            <div className="panel-heading"><div><p className="eyebrow">AI RESPONSE / GPTCOMING</p><h2>自然语言回答</h2></div><div className="result-actions"><button className="outline-button" type="button" onClick={() => { void createDashboardFromCurrent(); }}><LayoutDashboard size={14} />保存仪表盘</button><button className="copy-button" type="button" onClick={() => { void copyAnalysisSummary(); }}><Clipboard size={14} />{copied ? "已复制" : "复制回答"}</button><span className="tag"><i />已保存</span></div></div>
            <h3 className="ai-answer-question">{analysis.question}</h3>
            <div className="ai-answer-content">{analysis.ai_answer ?? analysis.summary}</div>
            {analysis.ai_limitation && <p className="ai-answer-limitation">数据范围提示：{analysis.ai_limitation}</p>}
          </article>
          <article className="panel evidence-panel"><div className="panel-heading"><div><p className="eyebrow">TRACEABILITY</p><h2>回答范围</h2></div><Activity size={20} /></div><div className="evidence-list">{evidenceRows(analysis.evidence).map(([label, value]) => <div key={label}><span>{label}</span><strong>{value}</strong></div>)}</div><div className="steps">{analysis.steps.map((step, index) => <div key={step}><i>{String(index + 1).padStart(2, "0")}</i><span>{step}</span></div>)}</div></article>
      </section>
      </>}
      {analysis && analysis.mode !== "ai_answer" && <>

        <section className="panel content-grid analysis-output reveal">
                  <div className="chart-panel">
            <div className="panel-heading"><div><p className="eyebrow">RESULT / 03</p><h2>{analysis.chart.title}</h2><small className="chart-unit">单位：{analysis.chart.unit ?? "数值"}</small></div><div className="result-actions"><div className="chart-sort" role="group" aria-label="图表排序"><button type="button" className={chartSort === "original" ? "active" : ""} onClick={() => setChartSort("original")}>原序</button><button type="button" className={chartSort === "desc" ? "active" : ""} onClick={() => setChartSort("desc")} aria-label="按数值从高到低"><ArrowDown size={12} /></button><button type="button" className={chartSort === "asc" ? "active" : ""} onClick={() => setChartSort("asc")} aria-label="按数值从低到高"><ArrowUp size={12} /></button></div><button className="outline-button" type="button" onClick={() => { void createDashboardFromCurrent(); }}><LayoutDashboard size={14} />保存仪表盘</button><button className="copy-button" type="button" onClick={() => { void copyAnalysisSummary(); }}><Clipboard size={14} />{copied ? "已复制" : "复制摘要"}</button><span className="tag"><i />已完成</span></div></div>
            <p className="summary">{analysis.summary}</p>
            {analysis.interpreted_question && <p className="interpreted-question">模型整理为：{analysis.interpreted_question}</p>}
            {!!analysis.insights?.length && <div className="insights" aria-label="自动洞察"><span className="insights-title">自动洞察</span>{analysis.insights.map((insight) => <p key={insight}>{insight}</p>)}</div>}
            {sortedItems.length ? <div className={analysis.chart.label_heading ? "bars time-bars" : "bars"}>
              {analysis.chart.label_heading && <div className="bar-row bar-headings">
                <span>{analysis.chart.label_heading}</span><b>{analysis.chart.unit ?? "数值"}</b>
              </div>}
              {sortedItems.map((item, index) => <div className="bar-row" key={`${item.label}-${index}`}>
              <span title={item.label}>{item.label}</span><div className="bar-track"><div className={item.value < 0 ? "bar negative" : "bar"} style={{ width: `${(Math.abs(item.value) / maxValue) * 100}%`, minWidth: item.value === 0 ? 0 : undefined }} /></div><b>{item.value.toLocaleString()}</b>
            </div>)}</div> : <p className="history-empty">暂无可绘制的数据</p>}
          </div>
          <div className="evidence-panel">
            <div className="panel-heading"><div><p className="eyebrow">TRACEABILITY</p><h2>每一步都有依据</h2></div><Activity size={20} /></div>
            <div className="evidence-list">{evidenceRows(analysis.evidence).map(([label, value]) => <div key={label}><span>{label}</span><strong>{value}</strong></div>)}</div>
            <div className="steps">{analysis.steps.map((step, index) => <div key={step}><i>{String(index + 1).padStart(2, "0")}</i><span>{step}</span></div>)}</div>
          </div>
        </section>

      </>}
      </section>

        <section className="panel datasets-panel reveal" id="datasets">
          <div className="panel-heading">
            <div><p className="eyebrow">DATA SOURCES / 02</p><h2>你的数据空间</h2></div>
            <span className="history-count">显示 {visibleDatasets.length}/{datasets.length} 个数据集 <i className="count-dot" /></span>
          </div>
          <div className="dataset-toolbar" aria-label="数据集搜索和排序">
            <label className="dataset-search"><Search size={15} /><input type="search" aria-label="搜索数据集" placeholder="搜索名称、字段或工作表" value={datasetQuery} onChange={event => setDatasetQuery(event.target.value)} /></label>
            <select aria-label="筛选数据集范围" value={datasetScope} onChange={event => setDatasetScope(event.target.value as "all" | "mine" | "shared")}>
              <option value="all">全部数据</option><option value="mine">我的数据集</option><option value="shared">共享及演示</option>
            </select>
            <select aria-label="数据集排序方式" value={datasetSort} onChange={event => setDatasetSort(event.target.value as "recent" | "name" | "rows")}>
              <option value="recent">最近导入</option><option value="name">按名称</option><option value="rows">按行数</option>
            </select>
            {(datasetQuery || datasetScope !== "all" || datasetSort !== "recent") && <button className="outline-button dataset-reset" type="button" onClick={() => { setDatasetQuery(""); setDatasetScope("all"); setDatasetSort("recent"); }}>重置</button>}
          </div>
          <div className="dataset-list">{visibleDatasets.map((dataset) => <article className={dataset.id === datasetId ? "dataset-row selected" : "dataset-row"} key={dataset.id}>
            <div className="dataset-primary">
              {renamingDataset?.id === dataset.id ? (
                <form className="dataset-rename-inline" onSubmit={event => { event.preventDefault(); void renameDataset(dataset); }}>
                  <label className="sr-only" htmlFor={`dataset-rename-${dataset.id}`}>数据集名称</label>
                  <input id={`dataset-rename-${dataset.id}`} autoFocus maxLength={160} value={renamingDataset.name} disabled={renamingDatasetPending}
                    onChange={event => setRenamingDataset({ id: dataset.id, name: event.target.value })} />
                  <button className="primary-button" type="submit" disabled={renamingDatasetPending || !renamingDataset.name.trim()}>{renamingDatasetPending ? "保存中…" : "保存"}</button>
                  <button className="outline-button" type="button" disabled={renamingDatasetPending} onClick={() => setRenamingDataset(null)}>取消</button>
                </form>
              ) : <button className="dataset-name" onClick={() => setDatasetId(dataset.id)}>
                <span className="dataset-glyph"><Database size={16} /></span>
                <span><strong>{dataset.name}{dataset.sheet_name || dataset.table_name ? ` · ${dataset.sheet_name ?? dataset.table_name}` : ""}</strong><small>{dataset.rows.toLocaleString()} 行 <i /> {dataset.columns.length} 个字段</small></span>
              </button>}
            </div>
            <div className="dataset-actions">
              <button className="icon-button" title="预览数据与质量检查" aria-label={`预览 ${dataset.name}`} disabled={previewing} onClick={() => { void previewDataset(dataset); }}><Eye size={16} /></button>
              <button className="icon-button" title="下载完整数据集 CSV" aria-label={`下载 ${dataset.name} 的完整 CSV`} disabled={downloadingDatasetId !== null} onClick={() => { void downloadDatasetCsv(dataset); }}><Download size={16} /></button>
              {dataset.can_delete && <>
                <button className="icon-button" title="重命名数据集" aria-label={`重命名 ${dataset.name}`} disabled={renamingDatasetPending} onClick={() => { setError(""); setRenamingDataset({ id: dataset.id, name: dataset.name }); }}><Pencil size={15} /></button>
                <button className="icon-button danger-button" title="删除数据集" aria-label={`删除 ${dataset.name}`} onClick={() => { void deleteDataset(dataset); }}><Trash2 size={16} /></button>
              </>}
            </div>
          </article>)}
          {!visibleDatasets.length && <p className="history-empty dataset-empty">没有符合条件的数据集。</p>}
          </div>
        <div className="postgres-import"><div className="postgres-import-heading"><div><strong>连接 PostgreSQL 业务数据</strong><small>只读读取所选数据表，并导入为当前账号的数据集快照。</small></div><Database size={18} /></div><div className="postgres-fields"><label>主机<input value={postgresHost} onChange={(event) => setPostgresHost(event.target.value)} placeholder="127.0.0.1" autoComplete="off" /></label><label>端口<input type="number" min="1" max="65535" value={postgresPort} onChange={(event) => setPostgresPort(event.target.value)} /></label><label>数据库<input value={postgresDatabase} onChange={(event) => setPostgresDatabase(event.target.value)} autoComplete="off" /></label><label>用户名<input value={postgresUsername} onChange={(event) => setPostgresUsername(event.target.value)} autoComplete="off" /></label><label>密码<input type="password" value={postgresPassword} onChange={(event) => setPostgresPassword(event.target.value)} autoComplete="new-password" /></label></div><div className="postgres-actions"><button className="outline-button" type="button" onClick={() => { void loadPostgresTables(); }} disabled={postgresLoading || !postgresDatabase.trim() || !postgresUsername.trim()}>{postgresLoading ? "连接中…" : "测试连接并读取数据表"}</button>{postgresTables.length > 0 && <><select aria-label="选择 PostgreSQL 数据表" value={postgresTableKey} onChange={(event) => setPostgresTableKey(event.target.value)}>{postgresTables.map((item) => <option key={`${item.schema}.${item.table}`} value={`${item.schema}.${item.table}`}>{item.schema}.{item.table}</option>)}</select><button className="primary-button" type="button" onClick={() => { void importPostgresTable(); }} disabled={postgresLoading || !postgresTableKey}>{postgresLoading ? "读取中…" : "导入所选表"}</button></>}</div><small className="postgres-note">凭据仅在请求期间使用，不会保存。导入会复制最多 50,000 行、25 MB 的表数据到本地 CSV；定时分析使用该快照，不会持续连接源数据库。</small></div>
      <DatasetJoin datasets={datasets} request={consoleRequest} onCreated={(dataset) => {
          setDatasets((current) => [...current.filter((item) => item.id !== dataset.id), dataset]);
          setDatasetId(dataset.id);
        }} />
      </section>
      <section className="panel workspace-panel reveal" id="workspaces" aria-labelledby="workspace-heading">
        <div className="panel-heading"><div><p className="eyebrow">TEAM WORKSPACE / 06</p><h2 id="workspace-heading">协作空间</h2><p className="panel-description">邀请团队成员，并选择共享给空间的业务数据集。</p></div>
          {activeWorkspace && <div className="workspace-header-actions"><span className="history-count">{activeWorkspace.members.length} 位成员 · {activeWorkspace.datasets.length} 个共享数据集</span>{activeWorkspace.role === "owner" && <button className="workspace-text-action" type="button" disabled={workspacePending} onClick={() => { if (window.confirm(`删除协作空间“${activeWorkspace.name}”？`)) void deleteOrLeaveWorkspace(); }}>删除空间</button>}</div>}
        </div>
        {!!workspaceInvitations.length && <div className="workspace-pending-invitations"><strong>待处理的空间邀请</strong>{workspaceInvitations.map((invitation) => <article key={invitation.id}><span><b>{invitation.workspace_name}</b><small>{invitation.invited_by} 邀请你加入 · {beijingDateTime.format(new Date(invitation.created_at + "Z"))}</small></span><div><button className="primary-button" type="button" disabled={workspacePending} onClick={() => { void answerWorkspaceInvitation(invitation, true); }}>接受</button><button className="outline-button" type="button" disabled={workspacePending} onClick={() => { void answerWorkspaceInvitation(invitation, false); }}>拒绝</button></div></article>)}</div>}
        <form className="workspace-create" onSubmit={(event) => { void createWorkspace(event); }}>
          <label htmlFor="workspace-name">新建空间</label><input id="workspace-name" value={workspaceName} maxLength={160} onChange={(event) => setWorkspaceName(event.target.value)} placeholder="例如：数据分析团队" />
          <button className="primary-button" type="submit" disabled={workspacePending || !workspaceName.trim()}>{workspacePending ? "创建中…" : "创建协作空间"}</button>
        </form>
        {workspaces.length > 1 && <label className="workspace-picker">当前空间<select value={activeWorkspace?.id ?? ""} onChange={(event) => setWorkspaceId(Number(event.target.value))}>{workspaces.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
        {workspaceError && <p className="error-message" role="alert">{workspaceError}</p>}
        {activeWorkspace && <>
          {activeWorkspace.role === "owner" && <form className="workspace-rename" onSubmit={(event) => { void renameWorkspace(event); }}><label htmlFor="workspace-rename">空间名称</label><input id="workspace-rename" value={workspaceEditName} maxLength={160} placeholder={activeWorkspace.name} onChange={(event) => setWorkspaceEditName(event.target.value)} /><button className="outline-button" type="submit" disabled={workspacePending || !workspaceEditName.trim()}>修改名称</button></form>}
          {activeWorkspace.role === "owner" && activeWorkspace.members.length > 1 && <form className="workspace-rename" onSubmit={(event) => { void transferWorkspaceOwner(event); }}><label htmlFor="workspace-owner-target">转移所有权</label><select id="workspace-owner-target" value={workspaceOwnerTarget} onChange={(event) => setWorkspaceOwnerTarget(event.target.value)}><option value="">选择新所有者</option>{activeWorkspace.members.filter((member) => member.role !== "owner").map((member) => <option key={member.user_id} value={member.user_id}>{member.name} · {member.email}</option>)}</select><button className="outline-button" type="submit" disabled={workspacePending || !workspaceOwnerTarget}>转移所有权</button></form>}
          <div className="workspace-overview"><div><strong>{activeWorkspace.name}</strong><small>你的角色：{activeWorkspace.role === "owner" ? "所有者" : activeWorkspace.role === "admin" ? "管理员" : "成员"}</small></div><div className="workspace-overview-actions">{activeWorkspace.role !== "owner" && <button className="workspace-text-action" type="button" disabled={workspacePending} onClick={() => { void deleteOrLeaveWorkspace(true); }}>退出空间</button>}{analysis?.analysis_id && <button className="outline-button" type="button" disabled={workspacePending || activeWorkspace.analyses.some((item) => item.id === analysis.analysis_id)} onClick={() => { void shareCurrentAnalysis(); }}>{activeWorkspace.analyses.some((item) => item.id === analysis.analysis_id) ? "当前分析已共享" : "分享当前分析"}</button>}</div></div>
          {(activeWorkspace.role === "owner" || activeWorkspace.role === "admin") && <div className="workspace-actions">
            <form className="workspace-invite" onSubmit={(event) => { void inviteWorkspaceMember(event); }}><label htmlFor="workspace-invite-email">邀请已注册成员</label><input id="workspace-invite-email" type="email" value={workspaceInviteEmail} onChange={(event) => setWorkspaceInviteEmail(event.target.value)} placeholder="成员邮箱" /><button className="outline-button" type="submit" disabled={workspacePending || !workspaceInviteEmail.trim()}>发送邀请</button><small>对方接受邀请后才会加入空间。</small></form>
            <div className="workspace-share"><label htmlFor="workspace-share-dataset">共享数据集</label><select id="workspace-share-dataset" value="" onChange={(event) => { if (event.target.value) void submitWorkspaceRequest(`/api/workspaces/${activeWorkspace.id}/datasets/${encodeURIComponent(event.target.value)}`, { method: "POST" }, "共享数据集失败"); }} disabled={workspacePending || !datasets.some((item) => !activeWorkspace.datasets.some((shared) => shared.id === item.id))}><option value="">选择当前可用数据集</option>{datasets.filter((item) => !activeWorkspace.datasets.some((shared) => shared.id === item.id)).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></div>
          </div>}
          {!!activeWorkspace.invitations.length && <div className="workspace-invitation-list"><strong>等待成员确认</strong>{activeWorkspace.invitations.map((invitation) => <div key={invitation.id}><span>{invitation.name}<small>{invitation.email}</small></span><button className="workspace-text-action" type="button" disabled={workspacePending} onClick={() => { void submitWorkspaceRequest(`/api/workspaces/${activeWorkspace.id}/invitations/${invitation.id}`, { method: "DELETE" }, "撤回邀请失败"); }}>撤回</button></div>)}</div>}
          <div className="workspace-columns"><div><strong>空间成员</strong><ul className="workspace-member-list">{activeWorkspace.members.map((member) => <li key={member.user_id}><span><b>{member.name}</b><small>{member.email}</small></span><div>{member.role === "owner" ? <em>所有者</em> : activeWorkspace.role === "owner" || activeWorkspace.role === "admin" ? <><select aria-label={`${member.name}的角色`} value={member.role} disabled={workspacePending} onChange={(event) => { void submitWorkspaceRequest(`/api/workspaces/${activeWorkspace.id}/members/${member.user_id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ role: event.target.value }) }, "修改成员角色失败"); }}><option value="member">成员</option><option value="admin">管理员</option></select><button className="icon-button danger-button" type="button" aria-label={`移除成员 ${member.name}`} disabled={workspacePending} onClick={() => { if (window.confirm(`将 ${member.name} 移出协作空间？`)) void submitWorkspaceRequest(`/api/workspaces/${activeWorkspace.id}/members/${member.user_id}`, { method: "DELETE" }, "移除成员失败"); }}><Trash2 size={14} /></button></> : <em>成员</em>}</div></li>)}</ul></div>
            <div><strong>共享数据集</strong><ul className="workspace-member-list">{activeWorkspace.datasets.map((shared) => <li key={shared.id}><span><b>{shared.name}</b><small>{shared.rows.toLocaleString()} 行 · 团队成员可用于各自的分析</small></span>{(activeWorkspace.role === "owner" || activeWorkspace.role === "admin") && <button className="icon-button danger-button" type="button" aria-label={`取消共享 ${shared.name}`} disabled={workspacePending} onClick={() => { void submitWorkspaceRequest(`/api/workspaces/${activeWorkspace.id}/datasets/${encodeURIComponent(shared.id)}`, { method: "DELETE" }, "取消共享失败"); }}><X size={15} /></button>}</li>)}</ul>{!activeWorkspace.datasets.length && <small className="workspace-empty">空间还没有共享数据集。</small>}</div></div>
          <div className="workspace-shared-analyses"><strong>空间共享分析</strong>{activeWorkspace.analyses.length ? activeWorkspace.analyses.map((item) => <article className="workspace-shared-analysis-card" key={item.id}><div className="workspace-shared-analysis-heading"><button className="workspace-shared-analysis-open" type="button" onClick={() => { void openAnalysis({ id: item.id }, true); }}><b>{item.question}</b><small>{item.summary}</small><em>{item.shared_by_name} · {beijingDateTime.format(new Date(item.created_at + "Z"))}</em></button>{item.can_unshare && <button className="icon-button danger-button" type="button" aria-label={`取消共享分析：${item.question}`} disabled={workspacePending} onClick={() => { void submitWorkspaceRequest(`/api/workspaces/${activeWorkspace.id}/analyses/${item.id}`, { method: "DELETE" }, "取消分析共享失败"); }}><X size={15} /></button>}</div><div className="workspace-comments-area"><button className="workspace-comments-toggle" type="button" aria-expanded={Boolean(expandedWorkspaceComments[item.id])} onClick={() => setExpandedWorkspaceComments((current) => ({ ...current, [item.id]: !current[item.id] }))}><span>{expandedWorkspaceComments[item.id] ? "收起评论" : "展开评论"}</span><small>{item.comments.length ? `${item.comments.length} 条讨论` : "暂无评论"}</small><span className={expandedWorkspaceComments[item.id] ? "workspace-comments-chevron expanded" : "workspace-comments-chevron"}>⌄</span></button>{expandedWorkspaceComments[item.id] && <div className="workspace-comments">{item.comments.length ? item.comments.map((comment) => <div className="workspace-comment" key={comment.id}><span><b>{comment.author}</b><time>{beijingDateTime.format(new Date(comment.created_at + "Z"))}</time><p>{comment.body}</p></span>{comment.can_delete && <button className="workspace-text-action" type="button" disabled={workspacePending} onClick={() => { void submitWorkspaceRequest(`/api/workspaces/${activeWorkspace.id}/analyses/${item.id}/comments/${comment.id}`, { method: "DELETE" }, "删除评论失败"); }}>删除</button>}</div>) : <small className="workspace-empty">还没有讨论，添加第一条评论。</small>}<form onSubmit={(event) => { void addWorkspaceComment(event, item.id); }}><input aria-label="评论内容" maxLength={2000} value={workspaceCommentDrafts[item.id] ?? ""} onChange={(event) => setWorkspaceCommentDrafts((current) => ({ ...current, [item.id]: event.target.value }))} placeholder="写下对这条分析的想法…" /><button className="outline-button" type="submit" disabled={workspacePending || !workspaceCommentDrafts[item.id]?.trim()}>发送</button></form></div>}</div></article>) : <small className="workspace-empty">空间成员可把自己的分析结果分享到这里。</small>}</div>
        </>}
        <small className="workspace-note">成员只能访问明确共享的数据集和分析。私人历史、告警、仪表盘及定时计划仍按账号隔离。</small>
      </section>

      <section className="panel schedules-panel reveal" id="schedules"><div className="panel-heading"><div><p className="eyebrow">SCHEDULED ANALYSIS / 04</p><h2>定时分析</h2><p className="panel-description">仅支持当前本地规则可执行的问题，按设定周期生成分析记忆和告警检查。</p></div><span className="history-count">{schedules.length} 个计划</span></div><div className="schedule-create"><label htmlFor="schedule-days">运行周期</label><div className="schedule-period"><input id="schedule-days" type="number" min="1" max="365" step="1" value={scheduleIntervalDays} onChange={(event) => setScheduleIntervalDays(Math.min(365, Math.max(1, Number(event.target.value) || 1)))} /><span>天</span></div><label htmlFor="schedule-time">运行时间</label><input id="schedule-time" className="schedule-time-input" type="time" value={scheduleExecutionTime} onChange={(event) => setScheduleExecutionTime(event.target.value)} /><button className="primary-button" type="button" onClick={() => { void createSchedule(); }} disabled={!question.trim() || !selectedDataset}>将当前问题设为定时分析</button></div>{schedules.length ? <div className="schedule-list">{schedules.map((schedule) => <article className="schedule-row" key={schedule.id}><div className="schedule-copy"><strong>{schedule.name} · {schedule.active ? "运行中" : "已暂停"}</strong><p>{schedule.question}</p><small>{datasets.find((item) => item.id === schedule.dataset_id)?.name ?? schedule.dataset_id} · 每 {schedule.interval_days} 天 {schedule.execution_time} · 下次运行 {beijingDateTime.format(new Date(schedule.next_run_at + "Z"))}{schedule.last_run_at ? ` · 上次运行 ${beijingDateTime.format(new Date(schedule.last_run_at + "Z"))}` : ""}</small>{schedule.last_error && <small className="schedule-error">上次运行失败：{schedule.last_error}</small>}</div><div className="schedule-actions">
          <button type="button" onClick={() => { void loadScheduleRuns(schedule.id); }}>运行记录</button>
          <button type="button" disabled={runningScheduleId !== null || scheduleSaving}
            onClick={() => { void runScheduleNow(schedule.id); }}>{runningScheduleId === schedule.id ? "运行中…" : "立即运行"}</button>
          <button type="button" disabled={scheduleSaving || runningScheduleId === schedule.id} onClick={() => {
            setScheduleEdit({ id: schedule.id, days: String(schedule.interval_days), time: schedule.execution_time });
            setScheduleEditError("");
          }}>编辑时间</button>
          <button type="button" disabled={scheduleSaving || runningScheduleId === schedule.id} onClick={() => { void setScheduleActive(schedule, !schedule.active); }}>{schedule.active ? "暂停" : "启用"}</button><button type="button" disabled={scheduleSaving || runningScheduleId === schedule.id} onClick={() => { void deleteSchedule(schedule); }}>删除</button></div>
        {scheduleRunFeedback?.id === schedule.id && (
          <p className={scheduleRunFeedback.error ? "schedule-run-feedback schedule-error" : "schedule-run-feedback"}
            role={scheduleRunFeedback.error ? "alert" : "status"}>{scheduleRunFeedback.message}</p>
        )}
        {scheduleEdit?.id === schedule.id && (
          <form className="schedule-time-edit" onSubmit={(event) => { event.preventDefault(); void saveScheduleTiming(); }}>
            <label>间隔天数
              <input type="number" min="1" max="365" step="1" required value={scheduleEdit.days} disabled={scheduleSaving}
                onChange={(event) => setScheduleEdit({ ...scheduleEdit, days: event.target.value })} />
            </label>
            <label>运行时间（北京时间）
              <input type="time" required value={scheduleEdit.time} disabled={scheduleSaving}
                onChange={(event) => setScheduleEdit({ ...scheduleEdit, time: event.target.value })} />
            </label>
            <button className="primary-button" type="submit" disabled={scheduleSaving || runningScheduleId === schedule.id}>{scheduleSaving ? "保存中…" : "保存时间"}</button>
            <button className="outline-button" type="button" disabled={scheduleSaving} onClick={() => setScheduleEdit(null)}>取消</button>
            {scheduleEditError && <p className="error-message" role="alert">{scheduleEditError}</p>}
          </form>
        )}
        {scheduleRuns?.scheduleId === schedule.id && (
          <div className="schedule-run-history">
            <strong>最近运行记录</strong>
            <ul className="alert-trigger-list">
              {scheduleRuns.items.length ? scheduleRuns.items.map((run) => (
                <li key={run.id}>
                  <span>{beijingDateTime.format(new Date(run.started_at))} · {run.error ? "失败" : "成功"}</span>
                  {run.error && <small className="schedule-error">{run.error}</small>}
                  {run.analysis_id !== null
                    ? <button type="button" onClick={() => { void openAnalysis({ id: run.analysis_id! }, true); }}>打开分析</button>
                    : !run.error && <small>关联的分析记忆已删除</small>}
                </li>
              )) : <li>暂无运行记录</li>}
            </ul>
          </div>
        )}
      </article>)}</div> : <p className="history-empty">还没有定时计划。填写一个本地规则支持的问题即可创建。</p>}<small className="schedule-note">运行时间使用北京时间（UTC+8）。计划在后端进程运行期间每 30 秒检查一次，到期后保存为新的分析记忆。</small></section>
      <section className="panel dashboards-panel reveal" id="dashboards">
        <div className="panel-heading">
          <h2>分析仪表盘</h2>
          <div className="dashboard-heading-actions">
            <span className="history-count">{dashboards.length} 个仪表盘</span>
            {analysis && <button className="outline-button" type="button" onClick={() => { void createDashboardFromCurrent(); }}><LayoutDashboard size={15} />保存当前分析</button>}
          </div>
        </div>
        {dashboardError && <p className="error-message" role="alert">{dashboardError}</p>}
        {dashboards.length ? (
          <div className="dashboard-grid">
            {dashboards.map((dashboard) => (
              <article className="dashboard-card" key={dashboard.id}>
                <div className="dashboard-card-heading">
                  <div>
                    <h3>{dashboard.name}</h3>
                    <small>{dashboard.item_count} 条分析 · 更新于 {new Date(dashboard.updated_at).toLocaleDateString("zh-CN")}</small>
                  </div>
                  <div className="dashboard-card-actions">
                    <button className="outline-button" type="button" disabled={dashboardPending !== null} onClick={() => {
                      setDashboardError("");
                      setDashboardEdit({ id: dashboard.id, name: dashboard.name });
                    }}>重命名</button>
                    <button className="icon-button danger-button" type="button" disabled={dashboardPending !== null}
                      aria-label={`删除仪表盘 ${dashboard.name}`} onClick={() => { void deleteDashboard(dashboard); }}><Trash2 size={15} /></button>
                  </div>
                </div>
                {dashboardEdit?.id === dashboard.id && (
                  <form className="dashboard-rename" onSubmit={(event) => {
                    event.preventDefault();
                    if (dashboardEdit.name.trim()) void updateDashboard(dashboard.id, { name: dashboardEdit.name });
                  }}>
                    <label>仪表盘名称
                      <input value={dashboardEdit.name} required maxLength={160} disabled={dashboardPending !== null}
                        onChange={(event) => setDashboardEdit({ id: dashboard.id, name: event.target.value })} />
                    </label>
                    <button className="primary-button" type="submit" disabled={dashboardPending !== null || !dashboardEdit.name.trim()}>保存</button>
                    <button className="outline-button" type="button" disabled={dashboardPending !== null} onClick={() => setDashboardEdit(null)}>取消</button>
                  </form>
                )}
                <div className="dashboard-items">
                  {dashboard.items.map((item, index) => (
                    <div className="dashboard-item" key={item.id}>
                      <button type="button" onClick={() => { void openAnalysis(item); }}><strong>{item.question}</strong><small>{item.summary}</small></button>
                      <div className="dashboard-item-actions">
                        <button className="dashboard-item-remove" type="button" aria-label={`上移 ${item.question}`} title="上移"
                          disabled={index === 0 || dashboardPending !== null}
                          onClick={() => { void updateDashboard(dashboard.id, { analysisId: item.id, direction: "up" }); }}><ArrowUp size={14} /></button>
                        <button className="dashboard-item-remove" type="button" aria-label={`下移 ${item.question}`} title="下移"
                          disabled={index === dashboard.items.length - 1 || dashboardPending !== null}
                          onClick={() => { void updateDashboard(dashboard.id, { analysisId: item.id, direction: "down" }); }}><ArrowDown size={14} /></button>
                        <button className="dashboard-item-remove" type="button" disabled={dashboardPending !== null}
                          aria-label={`从仪表盘移除 ${item.question}`} onClick={() => { void removeDashboardAnalysis(dashboard, item.id); }}><X size={14} /></button>
                      </div>
                      <div className="dashboard-item-preview">
                        {item.metrics.length > 0 && <div className="dashboard-metrics">
                          {item.metrics.map((metric) => <div key={metric.label}><span>{metric.label}</span><strong>{metric.value}</strong></div>)}
                        </div>}
                        {item.chart_items.length > 0 ? (
                          <div className="dashboard-mini-chart" aria-label={item.chart_title || "分析结果"}>
                            <div className="dashboard-mini-chart-heading">
                              <span>{item.chart_title || "分析结果"}</span>
                              <span>{item.chart_unit}</span>
                            </div>
                            {item.chart_items.map((point, pointIndex) => {
                              return <div className="dashboard-mini-row" key={`${point.label}-${pointIndex}`}>
                                <span title={point.label}>{point.label}</span>
                                <div className="dashboard-mini-track"><i style={{ width: dashboardBarWidth(item.chart_items, point.value) }} /></div>
                                <b>{point.value.toLocaleString("zh-CN")}</b>
                              </div>;
                            })}
                            {item.chart_total > item.chart_items.length && <small className="dashboard-mini-more">显示前 {item.chart_items.length} 项，共 {item.chart_total} 项</small>}
                          </div>
                        ) : item.answer_preview && <p className="dashboard-answer-preview">{item.answer_preview}</p>}
                      </div>
                    </div>
                  ))}
                </div>
                <button className="dashboard-add" type="button" disabled={!analysis || dashboardPending !== null}
                  onClick={() => { void addCurrentAnalysisToDashboard(dashboard); }}>＋ 加入当前分析</button>
              </article>
            ))}
          </div>
        ) : <p className="history-empty">保存分析后可在这里组合和回看常用结果。</p>}
      </section>

      <section className="panel alert-panel reveal" id="alerts" aria-labelledby="alert-center-heading">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">THRESHOLD ALERT / 05</p>
            <h2 id="alert-center-heading">指标告警</h2>
            <p className="panel-description">在同一处配置当前指标规则，并查看自动触发记录。</p>
          </div>
          <span className="history-count" role="status">{unreadAlertCount} 条未读</span>
        </div>
        {analysis && analysis.mode !== "ai_answer" && (
          <div className="alert-config-block">
            <div className="alert-form">
              <span className="alert-metric">监控指标：{analysis.chart.unit ?? "数值"}</span>
              <input aria-label="告警规则名称" value={alertRuleName} onChange={(event) => setAlertRuleName(event.target.value)} placeholder="规则名称" />
              <select aria-label="告警比较条件" value={alertOperator} onChange={(event) => setAlertOperator(event.target.value as AlertOperator)}><option value=">">大于</option><option value=">=">大于等于</option><option value="<">小于</option><option value="<=">小于等于</option><option value="=">等于</option></select>
              <input aria-label="告警阈值" type="number" value={alertThreshold} onChange={(event) => setAlertThreshold(event.target.value)} placeholder="阈值" />
              <button className="primary-button" type="button" onClick={() => { void evaluateAlert(); }} disabled={alertLoading || !alertThreshold.trim()}>{alertLoading ? "检查中…" : "即时检查"}</button>
              <button className="outline-button" type="button" onClick={() => { void saveAlertRule(); }} disabled={!alertRuleName.trim() || !alertThreshold.trim()}>保存规则</button>
            </div>
            {alertResult && <div className={alertResult.matched ? "alert-result triggered" : "alert-result"} role="status">
              <strong>{alertResult.matched ? `已触发 ${alertResult.matched} 个分组` : "当前没有触发分组"}</strong>
              <span>共检查 {alertResult.total} 个分组，条件为 {alertOperator} {Number(alertThreshold).toLocaleString("zh-CN")}。</span>
              {alertResult.triggered.length > 0 && <ul>{alertResult.triggered.map((item) => <li key={item.label}><span>{item.label}</span><b>{item.value.toLocaleString("zh-CN")}</b></li>)}</ul>}
            </div>}
          </div>
        )}
        <div className="recent-alert-heading">
          <strong>最近触发</strong>
          <div className="alert-feed-actions">
            {desktopAlertPermission !== "unsupported" && <button type="button" onClick={() => { void toggleDesktopAlerts(); }} title={desktopAlertPermission === "denied" ? "请在浏览器网站设置中允许通知" : undefined}>
              {desktopAlertsEnabled && desktopAlertPermission === "granted" ? "关闭桌面通知" : desktopAlertPermission === "denied" ? "浏览器已阻止通知" : "开启桌面通知"}
            </button>}
            <button type="button" onClick={() => { void loadRecentAlertTriggers(); }}>刷新</button>
            <button type="button" onClick={() => { void markAlertsRead(); }} disabled={!unreadAlertCount || markingAlertsRead}>全部标为已读</button>
          </div>
        </div>
        {alertFeedError && <p className="error-message" role="alert">{alertFeedError}</p>}
        {recentAlertTriggers.length ? (
          <ul className="alert-trigger-list">
            {recentAlertTriggers.map((trigger) => {
              const { id, read, rule_name, created_at, matched_count, matched, analysis_id } = trigger;
              return (
              <li key={id} className={read ? "read" : "unread"}>
                <span><i aria-hidden="true" />{rule_name} · {beijingDateTime.format(new Date(created_at))} · {matched_count} 个分组</span>
                <small>{matched.map((item) => `${item.label} ${item.value.toLocaleString("zh-CN")}`).join("、")}</small>
                <div className="alert-feed-actions">
                  {analysis_id !== null && <button type="button" onClick={() => { void openAnalysis({ id: analysis_id }, true); }}>打开分析</button>}
                  {!read && <button type="button" disabled={markingAlertsRead} onClick={() => { void markAlertsRead(id); }}>标为已读</button>}
                  <button type="button" aria-label={`删除告警记录：${rule_name} · ${beijingDateTime.format(new Date(created_at))}`} disabled={deletingAlertTriggerId !== null} onClick={() => { void removeAlertTrigger(trigger); }}>{deletingAlertTriggerId === id ? "删除中…" : "删除记录"}</button>
                </div>
              </li>
              );
            })}
          </ul>
        ) : alertFeedError ? <p className="history-empty">告警记录暂不可用。</p> : <p className="history-empty">暂无触发记录。</p>}
        {!!alertRules.length && <div className="alert-rules"><strong>已保存规则</strong>{alertRules.map((rule) => <div className="alert-rule-block" key={rule.id}><div className="alert-rule-row"><span><b>{rule.name}</b><small>{rule.metric_label} {rule.operator} {rule.threshold.toLocaleString("zh-CN")} · {rule.active ? "自动检查中" : "已暂停"}</small></span><button type="button" onClick={() => { void setAlertRuleActive(rule, !rule.active); }}>{rule.active ? "暂停" : "启用"}</button><button type="button" disabled={!analysis || analysis.chart.unit !== rule.metric_label} onClick={() => { void checkSavedRule(rule); }}>检查当前结果</button><button type="button" onClick={() => { void loadAlertTriggers(rule); }}>记录</button><button type="button" onClick={() => { void removeAlertRule(rule); }}>删除</button></div>{alertTriggers[rule.id] && <ul className="alert-trigger-list">{alertTriggers[rule.id].length ? alertTriggers[rule.id].map((trigger) => <li key={trigger.id}><span>{new Date(trigger.created_at).toLocaleString("zh-CN")} · {trigger.matched_count} 个分组</span><small>{trigger.matched.map((item) => `${item.label} ${item.value.toLocaleString("zh-CN")}`).join("、")}</small></li>) : <li>暂无触发记录</li>}</ul>}</div>)}</div>}
      </section>
      <section className="panel history-panel reveal" id="history"><div className="panel-heading"><div><p className="eyebrow">SAVED RUNS / 04</p><h2>分析记忆</h2></div><div className="history-tools"><label className="history-search"><Search size={15} /><input value={historyQuery} onChange={(event) => { setHistoryQuery(event.target.value); setHistoryPage(1); }} placeholder="搜索问题或摘要" aria-label="搜索分析历史" />{historyQuery && <button className="history-search-clear" type="button" aria-label="清空历史搜索" onClick={() => { setHistoryQuery(""); setHistoryPage(1); }}><X size={14} /></button>}</label><span className="history-count">{historyQuery.trim() ? `${historyTotal} 条匹配记录` : `${historyTotal} 条记录`}</span></div></div>{historyTotal > 0 ? <>
        <div className="history-list">{visibleHistory.map((item, index) => <div className="history-entry" key={item.id}><button className="history-item" onClick={() => { void openAnalysis(item); }}><span className="history-index">{String((currentHistoryPage - 1) * HISTORY_PAGE_SIZE + index + 1).padStart(2, "0")}</span><div className="history-copy"><strong>{item.question}</strong><p>{item.summary}</p></div><time>{new Date(item.created_at).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })}</time></button><button className="history-delete" aria-label={`删除分析记忆：${item.question}`} title="删除分析记忆" disabled={deletingHistoryId !== null} onClick={() => { void deleteAnalysis(item); }}><Trash2 size={16} /></button></div>)}</div>
        {historyPageCount > 1 && <nav className="history-pagination" aria-label="分析记忆分页">
          <button type="button" aria-label="上一页" disabled={currentHistoryPage === 1} onClick={() => setHistoryPage(currentHistoryPage - 1)}><ArrowLeft size={15} />上一页</button>
          <span>第 {currentHistoryPage} / {historyPageCount} 页 · 每页最多 {HISTORY_PAGE_SIZE} 条</span>
          <button type="button" aria-label="下一页" disabled={currentHistoryPage === historyPageCount} onClick={() => setHistoryPage(currentHistoryPage + 1)}>下一页<ArrowRight size={15} /></button>
        </nav>}
      </> : <p className="history-empty">{historyQuery.trim() ? "没有匹配的分析记录。" : "分析完成后，问题和摘要会保存在这里。"}</p>}</section>
    </main>
      {pendingWorkbook && <div className="modal-backdrop workbook-backdrop" onMouseDown={(event) => {
        if (event.target === event.currentTarget && !uploading) {
          setPendingWorkbook(null);
          setWorkbookSheets([]);
        }
      }}>
        <section className="preview-modal workbook-modal" role="dialog" aria-modal="true" aria-labelledby="workbook-modal-title" onKeyDown={(event) => {
          if (event.key === "Escape" && !uploading) {
            setPendingWorkbook(null);
            setWorkbookSheets([]);
          }
        }}>
          <div className="panel-heading"><div><p className="eyebrow">WORKSHEET SELECTION</p><h2 id="workbook-modal-title">选择要导入的{pendingWorkbook.name.toLowerCase().endsWith(".xlsx") ? "工作表" : "数据表"}</h2><small className="preview-count">{pendingWorkbook.name} · {workbookSheets.length} 个选项</small></div><button className="icon-button" type="button" aria-label="取消导入" disabled={uploading} onClick={() => { setPendingWorkbook(null); setWorkbookSheets([]); }}><X size={18} /></button></div>
          <p className="panel-description">每次导入一个表。需要导入其他表时，可再次选择同一个文件。</p>
          <label className="workbook-sheet-label" htmlFor="workbook-sheet">{pendingWorkbook.name.toLowerCase().endsWith(".xlsx") ? "工作表" : "数据表"}</label>
          <select ref={workbookSheetInput} id="workbook-sheet" className="workbook-sheet-select" value={selectedWorkbookSheet} onChange={(event) => setSelectedWorkbookSheet(event.target.value)} disabled={uploading}>
            {workbookSheets.map((sheet) => <option key={sheet} value={sheet}>{sheet}</option>)}
          </select>
          <div className="workbook-modal-actions"><button className="outline-button" type="button" disabled={uploading} onClick={() => { setPendingWorkbook(null); setWorkbookSheets([]); }}>取消</button><button className="primary-button" type="button" disabled={uploading || !selectedWorkbookSheet} onClick={() => { void confirmWorkbookSheet(); }}>{uploading ? "正在导入…" : "导入所选工作表"}</button></div>
        </section>
      </div>}
        {preview && <div className="modal-backdrop" role="presentation" onClick={() => { if (!savingClean) setPreview(null); }}><section className="preview-modal dataset-preview" onKeyDown={event => { if (!savingClean && event.key === "Escape") setPreview(null); }} role="dialog" aria-modal="true" aria-label={`${preview.name}数据预览`} onClick={(event) => event.stopPropagation()}><div className="panel-heading"><div><p className="eyebrow">DATA PREVIEW</p><h2>{preview.name}</h2><small className="preview-count">共 {preview.total_rows.toLocaleString()} 行</small></div><button className="icon-button" aria-label="关闭预览" onClick={() => { if (!savingClean) setPreview(null); }}><X size={18} /></button></div>
          <div className="quality-switch">
            <button disabled={savingClean} autoFocus aria-pressed={previewTab === "data"} onClick={() => setPreviewTab("data")}>数据预览 · 前 {preview.rows.length} 行</button>
            <button disabled={savingClean} aria-pressed={previewTab === "quality"} onClick={() => setPreviewTab("quality")}>质量检查与字段统计</button>
            <button disabled={savingClean} aria-pressed={previewTab === "browse"} onClick={() => setPreviewTab("browse")}>筛选与排序</button>
            <button disabled={savingClean} aria-pressed={previewTab === "clean"} onClick={() => setPreviewTab("clean")}>数据清洗</button>
          </div>
          {previewTab === "browse" ? <DatasetBrowser source={preview} request={consoleRequest} onCreated={dataset => {
            setDatasets(current => [...current, { ...dataset, can_delete: true }]);
            setDatasetId(dataset.id);
            setPreview(null);
            scrollToSection("datasets");
          }} /> : previewTab === "clean" ? <DatasetCleaning source={preview} request={consoleRequest}
            saving={savingClean} setSaving={setSavingClean} onCreated={dataset => {
              setDatasets(current => [...current, { ...dataset, can_delete: true }]);
              setDatasetId(dataset.id);
              setPreview(null);
              scrollToSection("datasets");
            }} /> : previewTab === "quality" ? <DatasetProfile id={preview.id} request={consoleRequest} busy={loading} analyze={prompt => {
            setPreview(null);
            setDatasetId(preview.id);
            setQuestion(prompt);
            scrollToSection("analysis");
            // 状态更新在下一次渲染生效，本次请求显式传入预览的数据集和问题。
            void runAnalysis(prompt, preview.id);
          }} /> : <div className="preview-table-wrap"><table><thead><tr>{preview.columns.map((column) => <th key={column}>{column}</th>)}</tr></thead><tbody>{preview.rows.map((row, index) => <tr key={index}>{preview.columns.map((column) => <td key={column}>{row[column] == null ? "—" : String(row[column])}</td>)}</tr>)}</tbody></table></div>}</section></div>}
  </div>;
}
