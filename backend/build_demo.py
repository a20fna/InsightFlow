"""从项目根目录运行 python -m backend.build_demo，更新公开样例。"""
import json
from pathlib import Path

import pandas as pd

from .app.analysis import analyze_frame


def main():
    root = Path(__file__).resolve().parents[1]
    orders = pd.read_csv(root / "data/ecommerce_orders.csv", encoding="utf-8-sig")
    examples = []
    # 只发布固定样例的聚合结果，避免将上传目录或订单明细带入静态站。
    for field, metric in [("品类", "销售额"), ("渠道", "销量"), ("客户分群", "销售额")]:
        result = analyze_frame(orders, f"按{field}统计{metric}合计", "电商订单")
        items = result["chart"]["items"]
        if sum(item["value"] for item in items) != orders[metric].sum():
            raise ValueError(f"{field}分组汇总与原始数据不一致")
        examples.append({
            "问题": result["question"], "指标": metric, "合计": result["metrics"][0]["value"],
            "分组": [{"名称": item["label"], "数值": item["value"]} for item in items],
            "洞察": result["insights"][0], "依据": result["summary"],
            "字段": result["evidence"]["fields"],
        })
    (root / "frontend/src/demo.json").write_text(
        json.dumps(examples, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )


if __name__ == "__main__":
    main()
