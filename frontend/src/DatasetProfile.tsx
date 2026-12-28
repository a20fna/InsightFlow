import { useEffect, useState } from "react";

type Field = {
  name: string;
  kind: string;
  missing: number;
  distinct: number;
  summary: string;
  actions: Record<string, string>;
};
type Profile = { rows: number; missing: number; duplicates: number; fields: Field[] };
type Props = {
  id: string;
  request: (path: string, options?: RequestInit) => Promise<Response>;
  analyze: (question: string) => void;
  busy: boolean;
};

function percent(count: number, total: number) {
  return total ? (100 * count / total).toFixed(2) + "%" : "—";
}

export default function DatasetProfile({ id, request, analyze, busy }: Props) {
  const [profile, setProfile] = useState<Profile>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [search, setSearch] = useState("");
  const [missingOnly, setMissingOnly] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setError("");
    request("/api/datasets/" + encodeURIComponent(id) + "/profile", { signal })
      .then(async response => {
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.detail || "检查失败");
        if (!signal.aborted) setProfile(payload);
      })
      .catch(reason => {
        if (!signal.aborted) setError(reason instanceof Error ? reason.message : "检查失败");
      });
    return () => controller.abort();
  }, [id, request, attempt]);

  if (error) return <p role="alert">{error} <button onClick={() => setAttempt(n => n + 1)}>重试</button></p>;
  if (!profile) return <p role="status">正在检查全部数据…</p>;
  const { rows, missing, duplicates, fields } = profile;
  const cells = rows * fields.length;
  const visible = fields.filter(field => (!missingOnly || field.missing > 0)
    && field.name.toLowerCase().includes(search.trim().toLowerCase()));

  return <>
    <div className="quality-summary">
      <div>完整率<strong>{percent(cells - missing, cells)}</strong></div>
      <div>缺失单元格<strong>{missing.toLocaleString()}</strong></div>
      <div>重复行（不含首条）<strong>{duplicates.toLocaleString()}</strong></div>
    </div>
    <p className="quality-note">检查全部 {rows.toLocaleString()} 行。空值、纯空白和数值列中的无穷值计为缺失，字段统计排除缺失值。</p>
    <div className="quality-tools">
      <input type="search" aria-label="搜索字段" placeholder="搜索字段" value={search} onChange={e => setSearch(e.target.value)} />
      <label><input type="checkbox" checked={missingOnly} onChange={e => setMissingOnly(e.target.checked)} /> 只看有缺失的字段</label>
      <span>{visible.length} / {fields.length} 个字段</span>
    </div>
    {visible.length === 0 ? <p role="status">没有符合条件的字段</p> :
      <div className="preview-table-wrap quality-fields"><table>
        <thead><tr><th>字段</th><th>类型</th><th>非空</th><th>缺失 / 缺失率</th><th>去重数</th><th>统计摘要</th><th>直接分析</th></tr></thead>
        <tbody>{visible.map(field => <tr key={field.name}>
          <td title={field.name}><strong>{field.name}</strong></td><td>{field.kind}</td>
          <td>{(rows - field.missing).toLocaleString()}</td>
          <td className={field.missing ? "has-missing" : ""}>{field.missing} / {percent(field.missing, rows)}</td>
          <td>{field.distinct.toLocaleString()}</td><td title={field.summary}>{field.summary}</td>
          <td>{Object.entries(field.actions).map(([label, question]) =>
            <button key={label} title={question} disabled={busy} onClick={() => analyze(question)}>{label}</button>)}</td>
        </tr>)}</tbody>
      </table></div>}
  </>;
}
