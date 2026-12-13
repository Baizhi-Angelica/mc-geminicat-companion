import os
import threading
import time
from contextlib import asynccontextmanager
from typing import Any, Dict, Optional

from dotenv import load_dotenv
from fastapi import FastAPI
from pydantic import BaseModel

GATEKEEPER_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.abspath(os.path.join(GATEKEEPER_DIR, ".."))
load_dotenv(dotenv_path=os.path.join(PROJECT_ROOT, ".env"))

MODEL_PATH = os.getenv("DECISION_MODEL_PATH", "./models/embeddinggemma-2-text-270m.litertlm")
_maker_lock = threading.Lock()
maker = None
decision_mod = None
resolved_model_path = None
mediapipe_version = None
init_error = None

WAKE_CONDITION = (
    "The player is addressing the bot, requesting a Minecraft task, asking a question, "
    "or reporting an urgent situation that needs a reply or action."
)

WAKE_POSITIVE_EXAMPLES = [
    "Player Steve says in Minecraft: Gemini 帮我砍点木头",
    "Player Steve says in Minecraft: 帮我合成一把铁镐",
    "Player Steve says in Minecraft: 1.21 的收纳袋怎么合成？",
    "Player Steve says in Minecraft: 救命有苦力怕！",
    "Player Steve says in Minecraft: 草有苦力怕快跑",
    "Player Steve says in Minecraft: 你去附近钓点鱼吧",
    "Player Steve says in Minecraft: 过来跟我一起下矿",
    "Player Steve says in Minecraft: Hey Gemini, can you mine some coal?",
]

WAKE_NEGATIVE_EXAMPLES = [
    "Player Steve says in Minecraft: 哈哈哈哈",
    "Player Steve says in Minecraft: 666",
    "Player Steve says in Minecraft: 嗯嗯",
    "Player Steve says in Minecraft: lol",
    "Player Steve says in Minecraft: ok",
    "Player Steve says in Minecraft: 哇塞好险",
    "Player Steve says in Minecraft: 等下我接个电话",
]

INTENT_CRITERIA = {
    "follow_player": "The player asks the bot to come over, follow them, or walk with them.",
    "stop_action": "The player tells the bot to stop moving, wait, stay still, or pause.",
    "tpa_to_player": "The player asks the bot to teleport to them or send a tpa request.",
    "start_fishing": "The player specifically asks the bot to go fishing with a fishing rod at water.",
    "flee_danger": "There is immediate danger like a creeper, lava, or urgent retreat.",
    "escalate_to_planner": (
        "The player asks to craft items, mine wood/ore/stone, farm crops, flatten terrain, "
        "give items, answer Minecraft questions, or chat."
    ),
}

INTENT_EXAMPLES = {
    "follow_player": [
        "Player Steve says in Minecraft: 跟我来一下",
        "Player Steve says in Minecraft: 过来这边",
        "Player Steve says in Minecraft: come follow me",
    ],
    "stop_action": [
        "Player Steve says in Minecraft: 别动停下",
        "Player Steve says in Minecraft: 先原地等我一下",
        "Player Steve says in Minecraft: stop right there",
    ],
    "tpa_to_player": [
        "Player Steve says in Minecraft: 传送过来吧",
        "Player Steve says in Minecraft: 发个 tpa 给我",
        "Player Steve says in Minecraft: teleport to me",
    ],
    "start_fishing": [
        "Player Steve says in Minecraft: 去水边钓鱼吧",
        "Player Steve says in Minecraft: 帮我钓几条鱼",
        "Player Steve says in Minecraft: go fish at the river",
    ],
    "flee_danger": [
        "Player Steve says in Minecraft: 快跑有苦力怕要炸了",
        "Player Steve says in Minecraft: 小心岩浆快撤",
        "Player Steve says in Minecraft: run away creeper behind you",
    ],
    "escalate_to_planner": [
        "Player Steve says in Minecraft: 帮我合成一套石镐和火把",
        "Player Steve says in Minecraft: 去砍点木头挖点煤矿",
        "Player Steve says in Minecraft: 把这片农田收割补种一下",
        "Player Steve says in Minecraft: 帮我把这块地整平一下",
        "Player Steve says in Minecraft: 1.21 的试炼密室怎么找？",
        "Player Steve says in Minecraft: 你背包里现在有什么材料？",
    ],
}

wake_question = None
intent_question = None


def _resolve_model_path(raw_path: str) -> str:
    if os.path.isabs(raw_path):
        return raw_path
    root_candidate = os.path.abspath(os.path.join(PROJECT_ROOT, raw_path))
    if os.path.exists(root_candidate):
        return root_candidate
    return os.path.abspath(os.path.join(GATEKEEPER_DIR, raw_path))


@asynccontextmanager
async def lifespan(app: FastAPI):
    global maker, decision_mod, resolved_model_path, mediapipe_version, init_error
    global wake_question, intent_question
    try:
        import mediapipe as mp
        from mediapipe.tasks.python import decision as mp_decision

        mediapipe_version = getattr(mp, "__version__", "unknown")
        decision_mod = mp_decision
        resolved_model_path = _resolve_model_path(MODEL_PATH)
        local_maker = None
        if os.path.exists(resolved_model_path):
            t0 = time.perf_counter()
            local_maker = mp_decision.DecisionMaker.create_from_model_path(resolved_model_path)
            local_wake_question = mp_decision.BooleanQuestion(
                condition=WAKE_CONDITION,
                threshold=0.5,
                positive_examples=WAKE_POSITIVE_EXAMPLES,
                negative_examples=WAKE_NEGATIVE_EXAMPLES,
            )
            local_intent_question = mp_decision.ChoiceQuestion(
                criteria=INTENT_CRITERIA,
                examples=INTENT_EXAMPLES,
                temperature=0.05,
            )
            local_maker.prewarm_boolean(local_wake_question)
            local_maker.prewarm_choice(local_intent_question)
            with _maker_lock:
                maker = local_maker
                wake_question = local_wake_question
                intent_question = local_intent_question
                init_error = None
            local_maker = None
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            print(
                f"[Gatekeeper] MediaPipe {mediapipe_version} DecisionMaker 已加载并预热 "
                f"({elapsed_ms:.0f}ms): {resolved_model_path}"
            )
        else:
            with _maker_lock:
                maker = None
                wake_question = None
                intent_question = None
                init_error = f"Model file not found: {resolved_model_path}"
            print(f"[Gatekeeper] 警告: 未找到模型文件 {resolved_model_path}，当前运行在降级规则模式")
    except Exception as e:
        if "local_maker" in locals() and local_maker is not None:
            try:
                local_maker.close()
            except Exception:
                pass
        with _maker_lock:
            if maker is not None:
                try:
                    maker.close()
                except Exception:
                    pass
                maker = None
            wake_question = None
            intent_question = None
            init_error = str(e)
        print(f"[Gatekeeper] MediaPipe 初始化/预热失败，回退规则模式: {e}")
    yield
    with _maker_lock:
        if maker is not None:
            try:
                maker.close()
            finally:
                maker = None


app = FastAPI(title="MC Gemini Gatekeeper (MediaPipe Decision Maker)", lifespan=lifespan)


class WakeRequest(BaseModel):
    sender: str
    message: str
    snapshot: Optional[Dict[str, Any]] = None


class RouteRequest(BaseModel):
    sender: str
    message: str


class ThreatRequest(BaseModel):
    snapshot: Dict[str, Any]


@app.get("/health")
def health():
    with _maker_lock:
        loaded = maker is not None and wake_question is not None and intent_question is not None
        err = init_error
    return {
        "ok": loaded,
        "status": "healthy" if loaded else "degraded",
        "model_loaded": loaded,
        "fallback": not loaded,
        "mediapipe_version": mediapipe_version,
        "model_path": resolved_model_path,
        "error": err,
    }


def _safe_float(val: Any, default: float) -> float:
    if val is None:
        return default
    try:
        f = float(val)
        return default if f != f else f
    except (TypeError, ValueError):
        return default


@app.post("/should_wake")
def should_wake(req: WakeRequest):
    t0 = time.perf_counter()
    text = f"Player {req.sender} says in Minecraft: {req.message}"
    with _maker_lock:
        if maker and wake_question:
            try:
                res = maker.evaluate_boolean(text, wake_question)
                return {
                    "wake": bool(res.value),
                    "probability": float(res.probability_true),
                    "confidence": float(res.confidence),
                    "latency_ms": round((time.perf_counter() - t0) * 1000.0, 2),
                }
            except Exception as e:
                print(f"[Gatekeeper] should_wake 推理异常，回退规则模式: {e}")
    return {
        "wake": True,
        "probability": 1.0,
        "fallback": True,
        "latency_ms": round((time.perf_counter() - t0) * 1000.0, 2),
    }


@app.post("/route_intent")
def route_intent(req: RouteRequest):
    t0 = time.perf_counter()
    text = f"Player {req.sender} says in Minecraft: {req.message}"
    with _maker_lock:
        if maker and intent_question:
            try:
                res = maker.evaluate_choice(text, intent_question)
                best_key = res.selected_key
                conf = float(res.probabilities.get(best_key, 0.0))
                return {
                    "intent": best_key,
                    "confidence": conf,
                    "probabilities": {k: float(v) for k, v in res.probabilities.items()},
                    "latency_ms": round((time.perf_counter() - t0) * 1000.0, 2),
                }
            except Exception as e:
                print(f"[Gatekeeper] route_intent 推理异常，回退规则模式: {e}")
    return {
        "intent": "escalate_to_planner",
        "confidence": 1.0,
        "fallback": True,
        "latency_ms": round((time.perf_counter() - t0) * 1000.0, 2),
    }


@app.post("/score_threat")
def score_threat(req: ThreatRequest):
    t0 = time.perf_counter()
    snap = req.snapshot if isinstance(req.snapshot, dict) else {}
    hp = _safe_float(snap.get("hp", 20), 20.0)
    raw_nearby = snap.get("nearby")
    nearby = [e for e in raw_nearby if isinstance(e, dict)] if isinstance(raw_nearby, list) else []
    hostile_types = {
        "creeper",
        "zombie",
        "skeleton",
        "spider",
        "cave_spider",
        "enderman",
        "witch",
        "drowned",
        "husk",
        "stray",
        "bogged",
        "breeze",
        "pillager",
        "vindicator",
        "ravager",
        "phantom",
        "warden",
        "blaze",
        "ghast",
        "hoglin",
        "piglin_brute",
    }
    hostiles = [
        e for e in nearby
        if str(e.get("type", "") or "").lower() in hostile_types and _safe_float(e.get("dist", 99), 99.0) <= 12.0
    ]

    if hp >= 16 and not hostiles:
        return {
            "score": 0.0,
            "hostiles": 0,
            "fast_path": True,
            "latency_ms": round((time.perf_counter() - t0) * 1000.0, 2),
        }

    close_bonus = sum(1.0 for e in hostiles if _safe_float(e.get("dist", 99), 99.0) <= 5.0)
    creeper_bonus = sum(
        1.5 for e in hostiles
        if str(e.get("type", "") or "").lower() == "creeper" and _safe_float(e.get("dist", 99), 99.0) <= 6.0
    )
    score = min(5.0, max(0.0, (20 - hp) * 0.25 + len(hostiles) * 1.1 + close_bonus * 0.6 + creeper_bonus))
    return {
        "score": round(float(score), 2),
        "hostiles": len(hostiles),
        "latency_ms": round((time.perf_counter() - t0) * 1000.0, 2),
    }


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        app,
        host=os.environ.get("GATEKEEPER_HOST") or "127.0.0.1",
        port=int(os.environ.get("GATEKEEPER_PORT") or "8765"),
    )
