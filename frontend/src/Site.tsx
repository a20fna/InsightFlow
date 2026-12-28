import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ArrowDown, ArrowDownRight, ArrowRight, ArrowUpRight, BarChart3, Database, FileCheck2, Sparkles } from "lucide-react";
import App from "./App";
import examples from "./demo.json";

const showcase = import.meta.env.MODE === "portfolio";

function OrderDemo() {
  const [current, select] = useState(0);
  const result = examples[current];
  const max = Math.max(...result.分组.map(item => item.数值));
  return <section className="demo-band" id="demo">
    <div className="site-wrap demo-content">
      <div>
        <h2>用电商订单试一次</h2>
        <p>选择一个问题，查看分析引擎预先计算的样例结果。</p>
        <div className="demo-questions">
          {examples.map((example, index) => <button key={example.问题}
            aria-pressed={index === current} onClick={() => select(index)}>
            {example.问题}<ArrowRight size={16} />
          </button>)}
        </div>
        {!showcase && <a className="site-button solid" href="/console">进入控制台自由提问 <ArrowUpRight size={16} /></a>}
      </div>
      <article className="demo-result" aria-live="polite" aria-atomic="true">
        <h3>{result.指标}合计 · {result.合计}</h3>
        {result.分组.map(item => <div className="demo-row" key={item.名称}>
          {item.名称}<span><i style={{ width: item.数值 / max * 100 + "%" }} /></span>
          <b>{item.数值.toLocaleString("zh-CN")}</b>
        </div>)}
        <p>{result.洞察}</p>
        <details><summary>查看分析依据</summary>
          <p>电商订单 · {result.字段.join("、")}<br />{result.依据}</p>
        </details>
      </article>
    </div>
  </section>;
}

export type Account = { name: string; email: string };

const actionHeaders = { "InsightFlow-Action": "1" };
const capabilities = [
  { icon: Database, title: "导入业务数据", description: "上传 CSV、Excel 或 SQLite 文件。浏览前 20 行数据，确认字段和格式。", detail: "CSV  /  XLSX  /  SQLite" },
  { icon: BarChart3, title: "从问题到图表", description: "用业务语言提出问题，查看分组汇总、指标与对应图表。", detail: "指标  /  分组结果" },
  { icon: FileCheck2, title: "追溯分析依据", description: "查看使用的字段与分析步骤，重开历史结果，或导出可离线阅读的报告。", detail: "分析依据  /  HTML 报告" },
];

function Brand() {
  return <a className="site-brand" href={showcase ? "#site-top" : "/"}><span><Sparkles size={18} /></span>InsightFlow</a>;
}

function DataLandscape() {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let pointerX = 0;
    let pointerY = 0;
    let currentX = 0;
    let currentY = 0;
    let width = 0;
    let height = 0;
    let playing = true;

    // The data lines share a coordinate system across viewport sizes.
    function draw(time: number) {
      if (!context || !element) return;
      const phase = reduced.matches ? 0 : time * .00045;
      currentX += (pointerX - currentX) * .06;
      currentY += (pointerY - currentY) * .06;
      context.clearRect(0, 0, width, height);
      const scale = width / 100;
      const colors = ["#5689d0", "#d58793", "#c69843"];
      for (let band = 0; band < colors.length; band++) {
        context.strokeStyle = colors[band];
        for (let row = 0; row < 12; row++) {
          context.globalAlpha = .24 + row * .035;
          context.lineWidth = row === 11 ? 2 : 1;
          context.beginPath();
          for (let column = 0; column <= 100; column++) {
            const x = column * scale;
            const envelope = Math.sin(Math.PI * column / 175) ** 2;
            const wave = Math.sin(column * .076 + band * 1.27 + phase + currentX) * height * .15;
            const y = height * (.81 + band * .036) + (wave - row * 6 + currentY * 26) * envelope;
            if (column === 0) context.moveTo(x, y);
            else context.lineTo(x, y);
          }
          context.stroke();
        }
      }
      context.globalAlpha = 1;
      if (playing && !reduced.matches) frame = window.requestAnimationFrame(draw);
    }

    function resize() {
      if (!element || !context) return;
      width = element.clientWidth;
      height = element.clientHeight;
      const density = Math.min(window.devicePixelRatio || 1, 2);
      element.width = Math.round(width * density);
      element.height = Math.round(height * density);
      context.setTransform(density, 0, 0, density, 0, 0);
      restart();
    }

    function restart() {
      window.cancelAnimationFrame(frame);
      draw(performance.now());
    }

    function move(event: PointerEvent) {
      if (reduced.matches) return;
      pointerX = (event.clientX / window.innerWidth - .5) * 1.2;
      pointerY = event.clientY / window.innerHeight - .5;
    }

    const resizeObserver = new ResizeObserver(resize);
    const visibilityObserver = new IntersectionObserver(([entry]) => {
      playing = entry.isIntersecting;
      restart();
    });
    resizeObserver.observe(element);
    visibilityObserver.observe(element);
    reduced.addEventListener("change", restart);
    window.addEventListener("pointermove", move, { passive: true });
    return () => {
      window.cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      visibilityObserver.disconnect();
      reduced.removeEventListener("change", restart);
      window.removeEventListener("pointermove", move);
    };
  }, []);

  return <canvas className="data-landscape" ref={canvas} aria-hidden="true" />;
}

function Home() {
  useEffect(() => {
    if (!("IntersectionObserver" in window) || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const observer = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        target.classList.add("arrived");
        observer.unobserve(target);
      }
    }, { threshold: .15 });
    document.querySelectorAll("[data-arrive]").forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, []);

  return <main>
    <section className="site-hero">
      <DataLandscape />
      <div className="site-wrap hero-copy">
        <p className="site-kicker">自然语言业务分析平台</p>
        <h1>InsightFlow</h1>
        <p className="hero-intro">从一个业务问题出发，让数据给出有据可查的答案。</p>
        <div className="site-hero-actions">
          <a className="site-button solid" href="#demo">免登录体验 <ArrowDown size={17} /></a>
          <a className="site-button light" href="#product">了解产品 <ArrowDown size={16} /></a>
        </div>
      </div>
    </section>
    <section className="site-wrap product-section" id="product">
      <div className="product-heading" data-arrive>
        <h2>从数据导入到分析报告</h2>
        <ArrowDownRight size={28} aria-hidden="true" />
      </div>
      <div className="capability-grid">
        {capabilities.map(({ icon: Icon, title, description, detail }) => <article className="capability" key={title} data-arrive>
          <Icon size={25} aria-hidden="true" />
          <h3>{title}</h3>
          <p>{description}</p>
          <small>{detail}</small>
        </article>)}
      </div>
    </section>
    <OrderDemo />
    <footer className="site-wrap site-footer"><Brand /><a href="#site-top">返回顶部 ↑</a></footer>
  </main>;
}

function AuthForm({ registering }: { registering: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const fields = Object.fromEntries(new FormData(event.currentTarget));
      const response = await fetch(registering ? "/api/auth/register" : "/api/auth/login", {
        method: "POST",
        headers: { ...actionHeaders, "Content-Type": "application/json" },
        body: JSON.stringify(fields),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        throw new Error(typeof payload?.detail === "string" ? payload.detail : "提交失败，请检查输入或稍后重试");
      }
      window.location.replace("/console");
    } catch (problem) {
      setError(problem instanceof TypeError ? "无法连接后端，请稍后重试" : (problem as Error).message);
      setBusy(false);
    }
  }

  return <main className="auth-page">
    <form className="auth-form" onSubmit={submit}>
      <h1>{registering ? "创建账号" : "登录 InsightFlow"}</h1>
      {registering && <label>姓名<input name="name" autoComplete="name" maxLength={80} required /></label>}
      <label>邮箱<input name="email" type="email" autoComplete="email" maxLength={254} required /></label>
      <label>密码<input name="password" type="password" autoComplete={registering ? "new-password" : "current-password"}
        minLength={8} maxLength={128} required placeholder={registering ? "至少 8 个字符" : undefined} /></label>
      {error && <p role="alert" className="auth-error">{error}</p>}
      <button className="site-button solid" disabled={busy}>{busy ? "提交中…" : registering ? "注册并进入控制台" : "登录"} <ArrowRight size={17} /></button>
      <p className="auth-switch">{registering ? "已有账号？" : "还没有账号？"} <a href={registering ? "/login" : "/register"}>{registering ? "登录" : "注册"}</a></p>
    </form>
  </main>;
}

function Portfolio() {
  return <div className="public-site" id="site-top">
    <header className="site-header"><nav className="site-wrap site-nav" aria-label="网站导航">
      <Brand />
      <a className="site-product-link" href="#product">产品介绍</a>
      <div className="site-nav-actions"><a className="site-button solid" href="#demo">体验样例</a></div>
    </nav></header>
    <Home />
  </div>;
}

export default showcase ? Portfolio : Site;

function Site() {
  const path = window.location.pathname.replace(/\/$/, "") || "/";
  const [account, setAccount] = useState<Account | null>(null);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState("");
  const [apiConnected, setApiConnected] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/auth/me", { signal: controller.signal });
        if (response.status === 401) {
          if (path === "/console") window.location.replace("/login");
          return;
        }
        if (!response.ok) throw new Error();
        if (path === "/login" || path === "/register") {
          window.location.replace("/console");
          return;
        }
        setAccount(await response.json());
      } catch {
        if (!controller.signal.aborted && path === "/console") setError("暂时无法确认会话，请检查后端服务后重试。");
      } finally {
        if (!controller.signal.aborted) setChecking(false);
      }
    }
    void load();
    const refreshSession = (event: PageTransitionEvent) => { if (event.persisted) window.location.reload(); };
    window.addEventListener("pageshow", refreshSession);
    return () => {
      controller.abort();
      window.removeEventListener("pageshow", refreshSession);
    };
  }, [path]);

  async function logout() {
    try {
      const response = await fetch("/api/auth/logout", { method: "POST", headers: actionHeaders });
      if (!response.ok) throw new Error();
      window.location.replace("/");
    } catch {
      setError("退出失败，请稍后重试。");
    }
  }

  return <div className={path === "/console" ? "console-site" : "public-site"} id="site-top">
    <header className="site-header"><nav className="site-wrap site-nav" aria-label="网站导航">
      <Brand />
      {path === "/" && <a className="site-product-link" href="#product">产品介绍</a>}
      {path === "/console" && account && <div className="console-account">
        <span className="console-connection"><i className={apiConnected ? "online" : ""} />{apiConnected ? "API 已连接" : "等待后端连接"}</span>
        <span className="console-user"><i>{Array.from(account.name)[0]}</i><span><strong>{account.name}</strong><small>{account.email}</small></span></span>
      </div>}
      <div className="site-nav-actions">
        {account ? <button className="site-nav-link" onClick={() => void logout()}>退出</button> : <>
          <a className="site-nav-link" href="/login">登录</a>
          <a className="site-nav-link register-link" href="/register">注册</a>
        </>}
        <a className="site-button solid nav-console" href="/console">控制台 <ArrowUpRight size={15} /></a>
      </div>
    </nav></header>
    {error && <p className="site-wrap auth-error" role="alert">{error}</p>}
    {path === "/" && <Home />}
    {(path === "/login" || path === "/register") && <AuthForm registering={path === "/register"} />}
    {path === "/console" && (account ? <App onConnectionChange={setApiConnected} /> : <main className="site-wrap route-status">
      <p>{checking ? "正在确认会话…" : error ? "控制台暂不可用" : "正在前往登录页…"}</p>
      {error && <button className="site-button solid" onClick={() => window.location.reload()}>重试</button>}
    </main>)}
    {!["/", "/login", "/register", "/console"].includes(path) && <main className="site-wrap route-status"><h1>找不到该页面</h1><a href="/">返回首页</a></main>}
  </div>;
}
