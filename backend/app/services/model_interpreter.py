import json
import os
import re
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

import pandas as pd


class ModelInterpretationError(ValueError):
    pass


DEFAULT_API_BASE_URL = "https://api.gptcoming.cn/v1"
DEFAULT_MODEL_NAME = "gpt-6.2-sol"


def model_settings() -> tuple[str, str, str] | None:
    api_key = os.getenv("OPENAI_API_KEY", "").strip()
    if not api_key:
        return None
    base_url = os.getenv("OPENAI_BASE_URL", DEFAULT_API_BASE_URL).strip().rstrip("/")
    model_name = os.getenv("OPENAI_MODEL", DEFAULT_MODEL_NAME).strip() or DEFAULT_MODEL_NAME
    return base_url, model_name, api_key


def model_fallback_name() -> str | None:
    settings = model_settings()
    return settings[1] if settings else None


def response_content(payload: dict[str, object]) -> str:
    choices = payload.get("choices")
    if isinstance(choices, list) and choices:
        choice = choices[0]
        if isinstance(choice, dict):
            message = choice.get("message")
            if isinstance(message, dict):
                content = message.get("content")
                if isinstance(content, str):
                    return content.strip()
                if isinstance(content, list):
                    text_parts = [
                        part.get("text", "") for part in content
                        if isinstance(part, dict) and isinstance(part.get("text"), str)
                    ]
                    return "".join(text_parts).strip()
            completion = choice.get("text")
            if isinstance(completion, str):
                return completion.strip()
    output_text = payload.get("output_text")
    return output_text.strip() if isinstance(output_text, str) else ""


def response_result(content: str) -> dict[str, str]:
    candidate = content.strip()
    if candidate.startswith("```"):
        candidate = candidate.split("\n", 1)[-1].rsplit("```", 1)[0].strip()
    object_start, object_end = candidate.find("{"), candidate.rfind("}")
    if object_start >= 0 and object_end > object_start:
        try:
            parsed = json.loads(candidate[object_start:object_end + 1])
        except json.JSONDecodeError:
            parsed = None
        if isinstance(parsed, dict):
            mode = parsed.get("mode", "analysis")
            question = next((
                parsed.get(key) for key in
                ("question", "normalized_question", "rewritten_question", "可执行问题", "标准问题")
                if isinstance(parsed.get(key), str) and parsed.get(key).strip()
            ), "")
            answer = next((
                parsed.get(key) for key in ("answer", "response", "回答", "回复")
                if isinstance(parsed.get(key), str) and parsed.get(key).strip()
            ), "")
            if mode in {"answer", "ai_answer", "natural_language", "direct_answer"} or (answer and not question):
                return {"mode": "answer", "answer": answer.strip(), "question": ""}
            if question:
                return {"mode": "analysis", "answer": answer.strip() if answer else "", "question": question.strip()}
            return {"mode": "answer", "answer": "", "question": ""}
    candidate = re.sub(r"^(?:可执行问题|标准问题|问题)\s*[:：]\s*", "", candidate)
    plain_text = candidate.strip().strip("`\"'“”‘’")
    if re.match(r"^(?:按|根据|各|统计|计算|汇总|查看)", plain_text):
        return {"mode": "analysis", "answer": "", "question": plain_text}
    return {"mode": "answer", "answer": plain_text, "question": ""}


def interpret_question(question: str, frame: pd.DataFrame) -> dict[str, str]:
    settings = model_settings()
    if settings is None:
        raise ModelInterpretationError("尚未配置自然语言模型")

    base_url, model_name, api_key = settings
    endpoint = base_url if base_url.endswith("/chat/completions") else f"{base_url}/chat/completions"
    fields = [
        {"字段": str(name)[:120], "类型": str(series.dtype)}
        for name, series in list(frame.items())[:200]
    ]
    if len(frame.columns) > 200:
        raise ModelInterpretationError("当前数据集字段过多，无法安全生成模型提示")

    serialized_rows = frame.to_json(orient="records", force_ascii=False, date_format="iso")
    maximum_data_chars = 24_000
    included_rows = len(frame)
    if len(serialized_rows) > maximum_data_chars:
        compact_rows = []
        included_rows = 0
        accumulated_chars = 2
        for row in frame.to_dict(orient="records"):
            encoded_row = json.dumps(row, ensure_ascii=False, default=str, separators=(",", ":"))
            row_size = len(encoded_row) + (1 if compact_rows else 0)
            if accumulated_chars + row_size > maximum_data_chars:
                break
            compact_rows.append(encoded_row)
            accumulated_chars += row_size
            included_rows += 1
        serialized_rows = "[" + ",".join(compact_rows) + "]"

    prompt = {
        "model": model_name,
        "temperature": 0,
        "messages": [
            {
                "role": "system",
                "content": (
                    "你是 InsightFlow 的业务数据分析助手。根据问题、字段和提供的数据行，只输出一个 JSON 对象。"
                    "若能准确映射到标准分组、聚合、筛选、时间趋势或排名，返回"
                    "{\"mode\":\"analysis\",\"question\":\"按字段统计指标，字段为值\",\"answer\":\"基于数据的简短直接回答\"}，"
                    "其中 question 必须是 InsightFlow 本地分析器可执行的中文表达式，answer 始终提供，作为本地校验失败时的自然语言回退。"
                    "去重计数、百分位和季度筛选的格式示例为“按渠道统计客户编号去重数”“统计响应分钟 P95”“订单日期在2026年第4季度”。"
                    "例如“2026-11-15之前的，不同用户的办公用品各自的销量合计”，字段含订单日期、客户编号、品类、销量时，"
                    "返回“按客户编号统计销量合计，订单日期早于2026-11-15，品类为办公用品”。"
                    "如果问题需要解释、比较、多步骤推理或现有结构化分析器不支持，返回"
                    "{\"mode\":\"answer\",\"answer\":\"面向用户的直接中文回答\"}。"
                    "回答必须依据给定数据，不可编造。若数据被截断或证据不足，明确说明范围和限制，并仍给出能支持的回答。"
                    "不输出 Markdown 围栏、代码或 JSON 以外的内容。"
                ),
            },
            {
                "role": "user",
                "content": json.dumps({
                    "问题": question,
                    "字段": fields,
                    "数据总行数": len(frame),
                    "随请求发送的行数": included_rows,
                    "数据是否完整": included_rows == len(frame),
                    "数据": json.loads(serialized_rows),
                }, ensure_ascii=False, default=str),
            },
        ],
    }
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    request = Request(endpoint, data=json.dumps(prompt).encode("utf-8"), headers=headers, method="POST")
    try:
        with urlopen(request, timeout=30) as response:
            payload = json.loads(response.read(64 * 1024).decode("utf-8"))
        content = response_content(payload)
        result = response_result(content)
    except HTTPError as error:
        if error.code in {401, 403}:
            detail = "模型服务拒绝了 API key（HTTP 401/403），请检查 key 是否属于该服务且仍有效"
        elif error.code == 404:
            detail = "模型服务未找到请求地址或模型（HTTP 404），请核对 API 地址和模型名"
        elif error.code == 429:
            detail = "模型服务限流或账户额度不足（HTTP 429）"
        else:
            detail = f"模型服务返回 HTTP {error.code}"
        raise ModelInterpretationError(detail) from error
    except (URLError, TimeoutError, OSError, KeyError, IndexError, TypeError, ValueError) as error:
        raise ModelInterpretationError("无法连接模型服务或响应格式不受支持，请检查网络和服务状态") from error

    if result["mode"] == "analysis" and (not result["question"] or len(result["question"]) > 500):
        raise ModelInterpretationError("模型没有生成可执行的问题表达式或直接回答")
    if result["mode"] == "answer" and not result["answer"]:
        raise ModelInterpretationError("模型没有生成直接回答")
    result["included_rows"] = str(included_rows)
    result["total_rows"] = str(len(frame))
    return result
