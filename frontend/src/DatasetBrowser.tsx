import { useEffect, useRef, useState } from "react";

type Source = { id: string; name: string; columns: string[] };
type Props = { source: Source; request: (path: string, options?: RequestInit) => Promise<Response>;
  onCreated: (data: Source & { rows: number }) => void };
type Page = { total: number; numbers: number[]; rows: Record<string, unknown>[] };
type Operator = "contains" | "equals" | "gte" | "lte" | "missing" | "present";
type Filter = { id: number; field: string; operator: Operator; value: string };
type SavedView = {
  id: number;
  name: string;
  filters: { field: string | null; operator: Operator; value: string }[];
  field: string | null;
  operator: Operator;
  value: string;
  sort: string | null;
  descending: boolean;
  columns: string[];
  created_at: string;
};

export default function DatasetBrowser({ source, request, onCreated }: Props) {
  const [filters, setFilters] = useState<Filter[]>([{ id: 0, field: "", operator: "contains", value: "" }]);
  const nextFilterId = useRef(1);
  const [savedViews, setSavedViews] = useState<SavedView[]>([]);
  const [savedViewName, setSavedViewName] = useState("");
  const [activeSavedViewId, setActiveSavedViewId] = useState<number | null>(null);
  const [savedViewsLoading, setSavedViewsLoading] = useState(false);
  const [savedViewPending, setSavedViewPending] = useState(false);
  const [sort, setSort] = useState("");
  const [descending, setDescending] = useState(false);
  const [pageNumber, setPageNumber] = useState(1);
  const [pageSize, setPageSize] = useState<20 | 50 | 100>(20);
  const [visibleColumns, setVisibleColumns] = useState<string[]>(source.columns);
  const [columnSearch, setColumnSearch] = useState("");
  const [page, setPage] = useState<Page>();
  const [error, setError] = useState("");
  const [exportError, setExportError] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [name, setName] = useState(source.name.slice(0, 151) + " · 筛选结果");
  const [retry, setRetry] = useState(0);
  const body = JSON.stringify({
    filters: filters.filter(rule => rule.operator === "missing" || rule.operator === "present"
      ? Boolean(rule.field) : Boolean(rule.value.trim()))
      .map(({ field: filterField, operator: filterOperator, value: filterValue }) => ({
        field: filterField || null, operator: filterOperator, value: filterValue,
      })),
    sort: sort || null, descending,
  });
  const path = "/api/datasets/" + encodeURIComponent(source.id) + "/browse?page=" + pageNumber + "&size=" + pageSize;

  useEffect(() => {
    setVisibleColumns(source.columns);
    setColumnSearch("");
    setFilters([{ id: 0, field: "", operator: "contains", value: "" }]);
    nextFilterId.current = 1;
    setSort("");
    setDescending(false);
    setPageNumber(1);
    setPage(undefined);
    setSavedViewName("");
    setActiveSavedViewId(null);
  }, [source.id]);

  function resetPage() { setPageNumber(1); setPage(undefined); }
  function updateFilter(id: number, change: Partial<Omit<Filter, "id">>) {
    setFilters(current => current.map(rule => rule.id === id ? { ...rule, ...change } : rule));
    resetPage();
  }

  useEffect(() => {
    const controller = new AbortController();
    setSavedViewsLoading(true);
    request(`/api/datasets/${encodeURIComponent(source.id)}/views`, { signal: controller.signal })
      .then(async response => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.detail || "读取保存视图失败");
        if (!controller.signal.aborted) setSavedViews(Array.isArray(data) ? data : []);
      })
      .catch(reason => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "读取保存视图失败");
      })
      .finally(() => { if (!controller.signal.aborted) setSavedViewsLoading(false); });
    return () => controller.abort();
  }, [source.id, request]);

  function applySavedView(view: SavedView) {
    const rules = Array.isArray(view.filters) && view.filters.length
      ? view.filters
      : [{ field: view.field, operator: view.operator, value: view.value }];
    nextFilterId.current = 0;
    setFilters(rules.map(rule => ({
      id: nextFilterId.current++, field: rule.field ?? "", operator: rule.operator, value: rule.value ?? "",
    })));
    setSort(view.sort ?? "");
    setDescending(Boolean(view.descending));
    const columns = (view.columns ?? []).filter(column => source.columns.includes(column));
    setVisibleColumns(columns.length ? columns : source.columns);
    setSavedViewName(view.name);
    setActiveSavedViewId(view.id);
    resetPage();
  }

  function resetView() {
    nextFilterId.current = 1;
    setFilters([{ id: 0, field: "", operator: "contains", value: "" }]);
    setSort("");
    setDescending(false);
    setVisibleColumns(source.columns);
    setColumnSearch("");
    setActiveSavedViewId(null);
    setSavedViewName("");
    resetPage();
  }

  async function saveCurrentView(updateExisting: boolean) {
    const name = savedViewName.trim();
    if (!name || !visibleColumns.length || savedViewPending) return;
    if (updateExisting && activeSavedViewId === null) return;
    setSavedViewPending(true); setError("");
    try {
      const endpoint = `/api/datasets/${encodeURIComponent(source.id)}/views`;
      const response = await request(updateExisting ? `${endpoint}/${activeSavedViewId}` : endpoint, {
        method: updateExisting ? "PUT" : "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...JSON.parse(body), columns: visibleColumns, name }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || (updateExisting ? "更新视图失败" : "保存视图失败"));
      setSavedViews(current => [data as SavedView, ...current.filter(view => view.id !== data.id)]);
      setSavedViewName(data.name);
      setActiveSavedViewId(data.id);
    } catch (reason) { setError(reason instanceof Error ? reason.message : updateExisting ? "更新视图失败" : "保存视图失败"); }
    finally { setSavedViewPending(false); }
  }

  async function deleteSavedView(view: SavedView) {
    if (savedViewPending || !window.confirm(`删除保存视图“${view.name}”？`)) return;
    setSavedViewPending(true); setError("");
    try {
      const response = await request(`/api/datasets/${encodeURIComponent(source.id)}/views/${view.id}`, { method: "DELETE" });
      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.detail || "删除视图失败");
      }
      setSavedViews(current => current.filter(item => item.id !== view.id));
      if (activeSavedViewId === view.id) setActiveSavedViewId(null);
      if (savedViewName === view.name) setSavedViewName("");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "删除视图失败"); }
    finally { setSavedViewPending(false); }
  }

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setLoading(true);
    setError("");
    request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body, signal: controller.signal })
      .then(async response => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.detail || "查询数据失败");
        if (active) setPage(data);
      }).catch(reason => { if (active) setError(reason.message || "查询数据失败"); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; controller.abort(); };
  }, [body, path, request, retry]);

  async function saveSubset() {
    setSaving(true); setError("");
    try {
      const response = await request("/api/datasets/" + encodeURIComponent(source.id) + "/subset", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...JSON.parse(body), name: name.trim() }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || "保存失败");
      onCreated(data);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "保存失败"); }
    finally { setSaving(false); }
  }

  async function exportFilteredCsv() {
    if (!visibleColumns.length) return;
    setExporting(true); setExportError("");
    try {
      const response = await request("/api/datasets/" + encodeURIComponent(source.id) + "/export.csv", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...JSON.parse(body), columns: visibleColumns }),
      });
      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.detail || "导出失败");
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url; link.download = "insightflow-filtered.csv";
      document.body.appendChild(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (reason) { setExportError(reason instanceof Error ? reason.message : "导出失败"); }
    finally { setExporting(false); }
  }

  const pages = page ? Math.max(1, Math.ceil(page.total / pageSize)) : 1;
  const visibleColumnSet = new Set(visibleColumns);
  const matchingColumns = source.columns.filter(column => column.toLocaleLowerCase().includes(columnSearch.toLocaleLowerCase()));
  return <div className="dataset-browser">
    <div className="browser-filter-group" aria-label="数据筛选条件">
      {filters.map((rule, index) => <div className="browser-filter-row" key={rule.id}>
        {index > 0 && <span className="browser-filter-and">且</span>}
        <select aria-label={`第${index + 1}条筛选字段`} value={rule.field} onChange={e => updateFilter(rule.id, { field: e.target.value })}>
          <option value="">全部字段</option>{source.columns.map(c => <option key={c} value={c}>{c}</option>)}
        </select>
        <select aria-label={`第${index + 1}条筛选方式`} value={rule.operator} onChange={e => updateFilter(rule.id, { operator: e.target.value as Operator })}>
          <option value="contains">包含文字</option><option value="equals" disabled={!rule.field}>等于</option>
          <option value="gte" disabled={!rule.field}>大于等于</option><option value="lte" disabled={!rule.field}>小于等于</option>
          <option value="missing" disabled={!rule.field}>为空</option><option value="present" disabled={!rule.field}>非空</option>
        </select>
        {!["missing", "present"].includes(rule.operator) &&
          <input type="search" aria-label={`第${index + 1}条筛选值`} placeholder="输入文字、数字或日期" value={rule.value}
            onChange={e => updateFilter(rule.id, { value: e.target.value })} />}
        {filters.length > 1 && <button className="outline-button browser-filter-remove" aria-label={`移除第${index + 1}条筛选条件`}
          onClick={() => { setFilters(current => current.filter(item => item.id !== rule.id)); resetPage(); }}>移除</button>}
      </div>)}
      <button className="outline-button browser-filter-add" onClick={() => {
        setFilters(current => [...current, { id: nextFilterId.current++, field: "", operator: "contains", value: "" }]);
      }}>＋ 添加筛选条件</button>
    </div>
    <div className="quality-tools browser-controls">
      <select aria-label="排序字段" value={sort} onChange={e => { setSort(e.target.value); resetPage(); }}>
        <option value="">原始顺序</option>{source.columns.map(c => <option key={c} value={c}>按「{c}」排序</option>)}
      </select>
      <button className="outline-button" disabled={!sort} aria-label={descending ? "切换为升序" : "切换为降序"}
        onClick={() => { setDescending(v => !v); resetPage(); }}>{descending ? "降序 ↓" : "升序 ↑"}</button>
    </div>
    <div className="browser-presets">
      <div className="browser-preset-save">
        <input aria-label="保存视图名称" maxLength={160} value={savedViewName} placeholder="输入名称保存当前视图"
          onChange={event => setSavedViewName(event.target.value)} />
        <button className="outline-button" disabled={savedViewPending || !savedViewName.trim() || !visibleColumns.length}
          onClick={() => { void saveCurrentView(false); }}>{savedViewPending ? "保存中…" : "另存为新视图"}</button>
        <button className="outline-button" disabled={savedViewPending || activeSavedViewId === null || !savedViewName.trim() || !visibleColumns.length}
          onClick={() => { void saveCurrentView(true); }}>{savedViewPending ? "保存中…" : "更新当前视图"}</button>
        <button className="outline-button" disabled={savedViewPending} onClick={resetView}>重置</button>
      </div>
      {savedViewsLoading ? <small className="browser-preset-note">正在读取保存视图…</small> : savedViews.length ? (
        <div className="browser-preset-list" aria-label="已保存视图">
          {savedViews.map(view => <div className="browser-preset-item" key={view.id}>
            <button type="button" className={`browser-preset-apply${activeSavedViewId === view.id ? " active" : ""}`} disabled={savedViewPending} onClick={() => applySavedView(view)}>
              <strong>{view.name}</strong><small>{view.filters?.length || view.field ? `${view.filters?.length || 1} 条筛选` : "全部数据"} · {view.columns.length} 个字段</small>
            </button>
            <button type="button" className="browser-preset-delete" disabled={savedViewPending} onClick={() => { void deleteSavedView(view); }}>删除</button>
          </div>)}
        </div>
      ) : <small className="browser-preset-note">还没有保存视图，当前筛选、排序和字段显示可保存供下次使用。</small>}
    </div>
    <div className="browser-view-tools">
      <details className="browser-column-picker">
        <summary>显示字段 {visibleColumns.length}/{source.columns.length}</summary>
        <div className="browser-column-menu">
          <input type="search" aria-label="搜索字段名称" placeholder="搜索字段" value={columnSearch}
            onChange={event => setColumnSearch(event.target.value)} />
          <div className="browser-column-actions">
            <button type="button" onClick={() => setVisibleColumns(source.columns)}>全选</button>
            <button type="button" onClick={() => setVisibleColumns([])}>清空</button>
          </div>
          <div className="browser-column-options">
            {matchingColumns.map(column => <label key={column}>
              <input type="checkbox" checked={visibleColumnSet.has(column)} onChange={() => setVisibleColumns(current =>
                current.includes(column) ? current.filter(item => item !== column) : source.columns.filter(item => current.includes(item) || item === column))} />
              <span>{column}</span>
            </label>)}
            {!matchingColumns.length && <small>没有匹配的字段</small>}
          </div>
        </div>
      </details>
      <span className="browser-column-note">列显示仅影响预览和 CSV 导出，另存数据集会保留全部字段。</span>
    </div>
    {error && <p role="alert">{error} <button onClick={() => setRetry(n => n + 1)}>重试</button></p>}
    <div className="browser-pager">
      <span>{page ? "匹配 " + page.total.toLocaleString() + " 行" : loading ? "查询中…" : "—"}</span>
      <label className="browser-page-size">每页
        <select aria-label="每页行数" value={pageSize} onChange={event => { setPageSize(Number(event.target.value) as 20 | 50 | 100); resetPage(); }}>
          <option value={20}>20</option><option value={50}>50</option><option value={100}>100</option>
        </select>行
      </label>
      <button className="outline-button" disabled={pageNumber <= 1 || loading} onClick={() => setPageNumber(n => n - 1)}>上一页</button>
      <span>{pageNumber} / {pages}</span>
      <button className="outline-button" disabled={pageNumber >= pages || loading} onClick={() => setPageNumber(n => n + 1)}>下一页</button>
    </div>
    <div className="preview-table-wrap browser-table"><table>
      <thead><tr><th>原数据行</th>{source.columns.filter(c => visibleColumnSet.has(c)).map(c => <th key={c}>{c}</th>)}</tr></thead>
      <tbody>{page?.rows.map((row, index) => <tr key={page.numbers[index]}>
        <td>{page.numbers[index]}</td>{source.columns.filter(c => visibleColumnSet.has(c)).map(c => <td key={c} title={row[c] == null ? "" : String(row[c])}>
          {row[c] == null || !String(row[c]).trim() ? <span className="has-missing">缺失</span> : String(row[c])}
        </td>)}
      </tr>)}</tbody>
    </table>{page && !page.total && <p className="browser-empty">没有符合条件的记录。</p>}</div>
    {page?.total ? <div className="quality-tools clean-save">
      <input aria-label="新数据集名称" maxLength={160} value={name} onChange={e => setName(e.target.value)} />
      <button className="primary-button" disabled={saving || !name.trim()} onClick={() => void saveSubset()}>
        {saving ? "正在保存…" : "另存 " + page.total.toLocaleString() + " 条结果"}
      </button>
      <button className="outline-button browser-export-button" disabled={exporting || !visibleColumns.length} onClick={() => void exportFilteredCsv()}>
        {exporting ? "正在导出…" : "导出筛选结果 CSV"}
      </button>
      {exportError && <p className="error-message browser-export-error" role="alert">{exportError} <button type="button" onClick={() => void exportFilteredCsv()}>重试导出</button></p>}
      <small className="browser-export-note">CSV 仅导出当前筛选结果和已勾选字段。公式样式文本会按普通文本导出。</small>
    </div> : null}
  </div>;
}
