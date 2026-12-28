import { useState } from "react";

type JoinSource = { id: string; name: string; columns: string[]; sheet_name?: string | null; table_name?: string | null };
type JoinPreview = {
  columns: string[];
  rows: Record<string, unknown>[];
  total_rows: number;
  left_rows: number;
  matched_rows: number;
  unmatched_rows: number;
};

export default function DatasetJoin({ datasets, request, onCreated }: {
  datasets: JoinSource[];
  request: (path: string, options?: RequestInit) => Promise<Response>;
  onCreated: (dataset: JoinSource & { rows: number }) => void;
}) {
  const [leftId, setLeftId] = useState("");
  const [rightId, setRightId] = useState("");
  const [leftKey, setLeftKey] = useState("");
  const [rightKey, setRightKey] = useState("");
  const [how, setHow] = useState<"left" | "inner">("left");
  const [name, setName] = useState("");
  const [preview, setPreview] = useState<JoinPreview | null>(null);
  const [error, setError] = useState("");
  const [created, setCreated] = useState("");
  const [pending, setPending] = useState<"preview" | "save" | null>(null);

  const left = datasets.find((dataset) => dataset.id === leftId);
  const right = datasets.find((dataset) => dataset.id === rightId);
  const ready = Boolean(left && right && leftKey && rightKey && leftId !== rightId);
  const defaultName = left && right ? `${left.sheet_name ?? left.table_name ?? left.name} + ${right.sheet_name ?? right.table_name ?? right.name}`.slice(0, 160) : "";

  function resetPreview() {
    setPreview(null);
    setCreated("");
    setError("");
  }

  async function submit(action: "preview" | "save") {
    if (!ready || pending) return;
    setPending(action);
    setError("");
    setCreated("");
    try {
      const response = await request(action === "preview" ? "/api/datasets/join/preview" : "/api/datasets/join", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          left_dataset_id: leftId, right_dataset_id: rightId, left_key: leftKey, right_key: rightKey, how,
          ...(action === "save" ? { name: name.trim() || defaultName } : {}),
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(typeof result.detail === "string" ? result.detail : "关联数据集失败，请核对选项。");
      if (action === "preview") {
        setPreview(result);
      } else {
        setPreview(null);
        setCreated(result.name);
        onCreated(result);
      }
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "关联数据集失败。");
    } finally {
      setPending(null);
    }
  }

  const datasetOptions = (excludedId: string) => datasets
    .filter((dataset) => dataset.id !== excludedId)
    .map((dataset) => <option key={dataset.id} value={dataset.id}>{dataset.name}{dataset.sheet_name || dataset.table_name ? ` · ${dataset.sheet_name ?? dataset.table_name}` : ""}</option>);
  const fieldOptions = (dataset: JoinSource | undefined) => dataset?.columns.map((field) => (
    <option key={field} value={field}>{field}</option>
  ));

  return (
    <section className="dataset-join" aria-labelledby="dataset-join-title">
      <div>
        <h3 id="dataset-join-title">关联数据集</h3>
        <p>用关联表给主表补充字段。关联表的键值须唯一，例如客户档案中的客户编号。保存后生成独立快照。</p>
      </div>
      {datasets.length < 2 ? <p>导入第二个数据集后，即可预览关联结果。</p> : (
        <form onSubmit={(event) => { event.preventDefault(); void submit("preview"); }}>
          <fieldset disabled={pending !== null}>
            <label>主表
              <select value={left?.id ?? ""} onChange={(event) => { setLeftId(event.target.value); setLeftKey(""); setName(""); resetPreview(); }}>
                <option value="">选择数据集</option>{datasetOptions(rightId)}
              </select>
            </label>
            <label>主表关联字段
              <select value={leftKey} disabled={!left} onChange={(event) => { setLeftKey(event.target.value); resetPreview(); }}>
                <option value="">选择字段</option>{fieldOptions(left)}
              </select>
            </label>
            <label>关联表
              <select value={right?.id ?? ""} onChange={(event) => { setRightId(event.target.value); setRightKey(""); setName(""); resetPreview(); }}>
                <option value="">选择数据集</option>{datasetOptions(leftId)}
              </select>
            </label>
            <label>关联表关联字段
              <select value={rightKey} disabled={!right} onChange={(event) => { setRightKey(event.target.value); resetPreview(); }}>
                <option value="">选择唯一字段</option>{fieldOptions(right)}
              </select>
            </label>
            <label>保留范围
              <select value={how} onChange={(event) => { setHow(event.target.value === "inner" ? "inner" : "left"); resetPreview(); }}>
                <option value="left">保留主表全部行</option>
                <option value="inner">仅保留匹配行</option>
              </select>
            </label>
            <label>新数据集名称
              <input maxLength={160} value={name} placeholder={defaultName || "输入名称"} onChange={(event) => setName(event.target.value)} />
            </label>
          </fieldset>
          <div className="dataset-join-actions">
            <button className="outline-button" type="submit" disabled={!ready || pending !== null}>{pending === "preview" ? "计算中…" : "预览关联"}</button>
            <button className="primary-button" type="button" disabled={!ready || !preview?.total_rows || pending !== null} onClick={() => { void submit("save"); }}>
              {pending === "save" ? "保存中…" : "保存为数据集"}
            </button>
          </div>
        </form>
      )}
      {error && <p className="error-message" role="alert">{error}</p>}
      {created && <p role="status">已保存并选中「{created}」，可在分析工作台提问。</p>}
      {ready && preview && (
        <div className="dataset-join-preview">
          <p role="status">主表 {preview.left_rows.toLocaleString()} 行，匹配 {preview.matched_rows.toLocaleString()} 行，未匹配 {preview.unmatched_rows.toLocaleString()} 行。结果 {preview.total_rows.toLocaleString()} 行。</p>
          {preview.rows.length ? (
            <div className="preview-table-wrap" tabIndex={0} role="region" aria-label="关联预览数据">
              <table>
                <thead><tr>{preview.columns.map((field) => <th scope="col" key={field}>{field}</th>)}</tr></thead>
                <tbody>{preview.rows.map((row, index) => <tr key={index}>{preview.columns.map((field) => <td key={field}>{row[field] == null ? "—" : String(row[field])}</td>)}</tr>)}</tbody>
              </table>
            </div>
          ) : <p>没有匹配行。可核对两侧字段或选择保留主表全部行。</p>}
        </div>
      )}
    </section>
  );
}
