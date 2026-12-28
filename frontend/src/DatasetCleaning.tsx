import { useEffect, useState } from "react";

type Source = { id: string; name: string; columns: string[] };
type Preview = {
  filled: number; missing: number; duplicates: number; removed: number; kept: number;
  rows: { number: number; filled: boolean; duplicate: boolean; missing: boolean; values: unknown[] }[];
};
type Props = {
  source: Source;
  request: (path: string, options?: RequestInit) => Promise<Response>;
  onCreated: (dataset: Source & { rows: number }) => void;
  saving: boolean;
  setSaving: (saving: boolean) => void;
};

export default function DatasetCleaning({ source, request, onCreated, saving, setSaving }: Props) {
  const [missing, setMissing] = useState(true);
  const [duplicates, setDuplicates] = useState(true);
  const [field, setField] = useState("");
  const [key, setKey] = useState("");
  const [keep, setKeep] = useState("first");
  const [strategy, setStrategy] = useState("drop");
  const [replacement, setReplacement] = useState("");
  const filling = missing && strategy !== "drop";
  const [page, setPage] = useState(1);
  const [retained, setRetained] = useState(false);
  const [name, setName] = useState(source.name.slice(0, 153) + " · 清洗版");
  const [result, setResult] = useState<Preview>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const url = "/api/datasets/" + encodeURIComponent(source.id) + "/clean";
  const rules = { missing, duplicates, field: missing && field ? field : null,
    key: duplicates && key ? key : null, keep, strategy, replacement: filling && strategy === "custom" ? replacement : "" };
  const body = JSON.stringify(rules);
  const hint = filling && !field ? "请选择需要填充的字段。" :
    filling && strategy === "custom" && !replacement.trim() ? "请输入填充值。" : "";
  const enabled = missing || duplicates;

  function resetView() {
    setResult(undefined);
    setPage(1);
    setError("");
  }

  useEffect(() => {
    if (!enabled || hint) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(() => {
    request(url + "/preview?page=" + page + "&retained=" + retained, {
      signal, method: "POST", headers: { "Content-Type": "application/json" }, body,
    }).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || "无法预览清洗结果");
      if (!signal.aborted) setResult(data);
    }).catch(reason => {
      if (!signal.aborted) setError(reason.message);
    });
    }, 220);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [body, hint, enabled, request, page, retained, url, retry]);

  async function save() {
    setSaving(true);
    setError("");
    try {
      const response = await request(url, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...rules, name: name.trim() }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || "保存失败");
      onCreated(data);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  const pages = result ? Math.max(1, Math.ceil((retained ? result.kept : result.removed) / 20)) : 1;
  return <fieldset className="cleaning" disabled={saving}>
    <div className="quality-tools cleaning-rule">
      <label><input type="checkbox" checked={duplicates} onChange={e => { resetView(); setDuplicates(e.target.checked); }} />重复记录</label>
      <select disabled={!duplicates} aria-label="去重依据" value={key} onChange={e => { resetView(); setKey(e.target.value); }}>
        <option value="">整行去重</option>
        {source.columns.map(c => <option key={c} value={c}>按「{c}」去重</option>)}
      </select>
      <select disabled={!duplicates} aria-label="保留顺序" value={keep} onChange={e => { resetView(); setKeep(e.target.value); }}>
        <option value="first">保留首条</option><option value="last">保留末条</option>
      </select>
      {duplicates && key && <small>按原行序判断，空键不合并</small>}
    </div>
    <div className="quality-tools cleaning-rule">
      <label><input type="checkbox" checked={missing} onChange={e => { resetView(); setMissing(e.target.checked); }} />缺失处理</label>
      <select disabled={!missing} aria-label="检查缺失的字段" value={field} onChange={e => { resetView(); setField(e.target.value); }}>
        <option value="">{filling ? "请选择字段" : "任一字段缺失"}</option>
        {source.columns.map(column => <option key={column} value={column}>{column}</option>)}
      </select>
      <select disabled={!missing} aria-label="缺失处理方式" value={strategy} onChange={e => {
        resetView(); setStrategy(e.target.value); setRetained(e.target.value !== "drop");
      }}>
        <option value="drop">移除缺失行</option><option value="mean">均值填充</option>
        <option value="median">中位数填充</option><option value="mode">众数填充</option>
        <option value="custom">自定义填充</option>
      </select>
      {filling && strategy === "custom" && <input aria-label="填充值" placeholder="输入填充值" maxLength={160}
        value={replacement} onChange={e => { resetView(); setReplacement(e.target.value); }} />}
    </div>
    {!enabled ? <p>请至少选择一项规则。</p> : hint ? <p role="status">{hint}</p> : error ? <p role="alert">{error} <button onClick={() => { setError(""); setRetry(n => n + 1); }}>重新预览</button></p> :
      !result ? <p role="status">正在检查数据…</p> : <>
        <div className="quality-summary">
          <div>保留行数<strong>{result.kept.toLocaleString()}</strong></div>
          <div>移除行数<strong>{result.removed.toLocaleString()}</strong></div>
          <div>{filling ? "填充行" : "缺失行"} / 重复行<strong>{filling ? result.filled : result.missing} / {result.duplicates}</strong></div>
        </div>
        <p className="quality-note">数据行号从 1 开始，不含表头。{filling ? "先去重，再用保留记录中的有效值计算填充值。" : "多项命中只移除一次。"}另存为个人数据集，原数据保持不变。</p>
        <div className="quality-switch">
          {[false, true].map(value => <button key={String(value)} aria-pressed={retained === value} onClick={() => {
            if (retained !== value) { resetView(); setRetained(value); }
          }}>{value ? "保留记录" : "移除记录"}</button>)}
          <button disabled={page <= 1} onClick={() => { setResult(undefined); setPage(page - 1); }}>上一页</button>
          <span>{page} / {pages}</span>
          <button disabled={page >= pages} onClick={() => { setResult(undefined); setPage(page + 1); }}>下一页</button>
        </div>
        {result.rows.length > 0 && <div className="preview-table-wrap quality-fields"><table>
          <thead><tr><th>原数据行</th>{!retained && <th>移除原因</th>}{source.columns.map(c => <th key={c}>{c}</th>)}</tr></thead>
          <tbody>{result.rows.map(row => <tr key={row.number}>
            <td>{row.number}</td>{!retained && <td className="has-missing">{[!filling && row.missing && "缺失", row.duplicate && "重复"].filter(Boolean).join("、")}</td>}
            {row.values.map((v, i) => row.filled && source.columns[i] === field ?
              <td key={i} className="clean-filled" title={String(v)}>缺失 → {String(v)}</td> : v == null || !String(v).trim() ? <td key={i} className="has-missing">缺失</td> : <td key={i} title={String(v)}>{String(v)}</td>)}
          </tr>)}</tbody>
        </table></div>}
        {!result.rows.length && result.kept > 0 && !retained && <p>没有移除记录，可切换到保留记录查看结果。</p>}
        {!result.removed && !result.filled ? <p role="status">没有符合规则的记录，无需清洗。</p> : !result.kept ?
          <p role="alert">清洗后没有剩余记录，请调整规则。</p> :
          <div className="quality-tools clean-save">
            <input aria-label="新数据集名称" maxLength={160} value={name} onChange={e => setName(e.target.value)} />
            <button className="primary-button" disabled={!name.trim()} onClick={() => void save()}>{saving ? "正在保存…" : "另存并选用"}</button>
          </div>}
      </>}
  </fieldset>;
}
